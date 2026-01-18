const express = require('express');
const https = require('https');
const http = require('http'); // Required for fallback
const fs = require('fs');
const mongoose = require('mongoose');
const cors = require('cors');
const { Server } = require('socket.io');
const path = require('path');

const authRoutes = require('./routes/auth');
const Message = require('./models/Message');

const app = express();
const PORT = process.env.PORT || 4000;

// --- SSL/TLS Certificate Loading ---
// We expect server.key and server.cert to be in the project root (../)
let server;
let isHttps = false;

try {
  const options = {
    key: fs.readFileSync(path.join(__dirname, '../server.key')),
    cert: fs.readFileSync(path.join(__dirname, '../server.cert'))
  };
  server = https.createServer(options, app);
  isHttps = true;
  console.log('✅ HTTPS Security Enabled. WebRTC audio/video will work on LAN/Mobile.');
} catch (err) {
  console.error('⚠️  Could not load SSL Certificates (server.key/server.cert) from project root.');
  console.error('⚠️  Falling back to HTTP. Note: Voice/Video calls require HTTPS on non-localhost devices.');
  console.error(`   Error: ${err.message}`);
  server = http.createServer(app);
}

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

// Database Connection
mongoose.connect('mongodb://localhost:27017/chat-e2ee', {
  useNewUrlParser: true,
  useUnifiedTopology: true
}).then(() => console.log('✅ MongoDB Connected'))
  .catch(err => console.error('❌ MongoDB Connection Error:', err));

// Routes
app.use('/api/auth', authRoutes);

// Socket.IO Setup
const io = new Server(server, {
  cors: { 
    origin: "*", 
    methods: ["GET", "POST"] 
  }
});

// --- Online Status Tracking ---
// Map: UserId -> Set of Socket IDs (handles multiple tabs/devices per user)
const onlineUsers = new Map();

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Join a private room for the user
  socket.on('join', (userId) => {
    socket.join(userId);
    socket.userId = userId; // Store for disconnect handling

    // Add to online users tracking
    if (!onlineUsers.has(userId)) {
        onlineUsers.set(userId, new Set());
    }
    onlineUsers.get(userId).add(socket.id);

    // If this is the user's first active connection, broadcast they are Online
    if (onlineUsers.get(userId).size === 1) {
        io.emit('user_status', { userId, status: 'online' });
    }

    // Send the connecting user the list of currently online users
    const onlineList = Array.from(onlineUsers.keys());
    socket.emit('online_users_list', onlineList);
    
    console.log(`User ${userId} joined. Online users: ${onlineUsers.size}`);
  });

  // --- Chat Features ---

  socket.on('private_message', async ({ senderId, receiverId, encryptedContent, iv }) => {
    try {
      const newMessage = new Message({ senderId, receiverId, encryptedContent, iv });
      await newMessage.save();

      const msgData = {
        _id: newMessage._id,
        senderId,
        encryptedContent,
        iv,
        timestamp: new Date(),
        isEdited: false,
        reactions: []
      };

      io.to(receiverId).emit('receive_message', msgData);
      io.to(senderId).emit('message_sent', { ...msgData, receiverId });

    } catch (err) {
      console.error('Error sending message:', err);
    }
  });

  socket.on('edit_message', async ({ messageId, senderId, newEncryptedContent, newIv }) => {
    try {
      const msg = await Message.findById(messageId);
      if (!msg || msg.senderId.toString() !== senderId) return;

      msg.encryptedContent = newEncryptedContent;
      msg.iv = newIv;
      msg.isEdited = true;
      await msg.save();

      const updateData = { messageId, newEncryptedContent, newIv, isEdited: true };
      io.to(msg.receiverId.toString()).emit('message_updated', updateData);
      io.to(msg.senderId.toString()).emit('message_updated', updateData);
    } catch (err) { console.error(err); }
  });

  socket.on('delete_message', async ({ messageId, senderId }) => {
    try {
      const msg = await Message.findById(messageId);
      if (!msg || msg.senderId.toString() !== senderId) return;

      await Message.findByIdAndDelete(messageId);
      io.to(msg.receiverId.toString()).emit('message_deleted', { messageId });
      io.to(msg.senderId.toString()).emit('message_deleted', { messageId });
    } catch (err) { console.error(err); }
  });

  socket.on('add_reaction', async ({ messageId, userId, emoji }) => {
    try {
      const msg = await Message.findById(messageId);
      if (!msg) return;

      const existingReactionIndex = msg.reactions.findIndex(r => r.userId.toString() === userId && r.emoji === emoji);
      if (existingReactionIndex > -1) {
        msg.reactions.splice(existingReactionIndex, 1);
      } else {
        msg.reactions.push({ userId, emoji });
      }
      await msg.save();

      io.to(msg.receiverId.toString()).emit('reaction_updated', { messageId, reactions: msg.reactions });
      io.to(msg.senderId.toString()).emit('reaction_updated', { messageId, reactions: msg.reactions });
    } catch (err) { console.error(err); }
  });

  socket.on('get_history', async ({ userId1, userId2 }) => {
    try {
      const messages = await Message.find({
        $or: [
          { senderId: userId1, receiverId: userId2 },
          { senderId: userId2, receiverId: userId1 }
        ]
      }).sort({ timestamp: 1 });
      socket.emit('history_data', messages);
    } catch (err) { console.error(err); }
  });

  // --- WebRTC Signaling (Audio/Video Call) ---

  socket.on('call_user', (data) => {
    // data: { to, offer, senderId, isVideo }
    io.to(data.to).emit('call_made', {
      offer: data.offer,
      senderId: data.senderId,
      isVideo: data.isVideo
    });
  });

  socket.on('make_answer', (data) => {
    // data: { to, answer }
    io.to(data.to).emit('answer_made', {
      answer: data.answer
    });
  });

  socket.on('ice_candidate', (data) => {
    // data: { to, candidate }
    io.to(data.to).emit('ice_candidate', {
      candidate: data.candidate
    });
  });

  socket.on('reject_call', (data) => {
    io.to(data.to).emit('call_rejected');
  });

  socket.on('hangup_call', (data) => {
    io.to(data.to).emit('call_ended');
  });

  socket.on('disconnect', () => {
    // Remove user from online tracking
    if (socket.userId && onlineUsers.has(socket.userId)) {
        const userSockets = onlineUsers.get(socket.userId);
        userSockets.delete(socket.id);
        
        // If user has no more open tabs/sockets, mark as offline
        if (userSockets.size === 0) {
            onlineUsers.delete(socket.userId);
            io.emit('user_status', { userId: socket.userId, status: 'offline' });
        }
    }
    console.log('User disconnected');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const protocol = isHttps ? 'https' : 'http';
  console.log(`🚀 Server running on ${protocol}://localhost:${PORT}`);
  if (!isHttps) console.log(`⚠️  NOTE: Connect via localhost only. External IPs will fail WebRTC without HTTPS.`);
});