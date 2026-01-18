const currentUser = JSON.parse(localStorage.getItem('chat_user'));
if (!currentUser) window.location.href = 'index.html';

// --- 1. Security Check for WebRTC ---
// Microphones ONLY work on HTTPS or Localhost.
if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    alert("⚠️ Voice/Video calls will NOT work!\n\nYou are accessing this via HTTP on a remote device.\nBrowsers block microphone access on insecure connections.\nPlease setup HTTPS (server.key/server.cert) and access via https://IP:3000");
}

const socket = io();
let selectedUser = null;
let sessionKey = null;
let contextMessageId = null;
let editingMessageId = null;

// Track online users
let onlineUsersSet = new Set();

// --- SIDEBAR UI LOGIC ---
const sidebar = document.getElementById('sidebar');
const sidebarOverlay = document.getElementById('sidebarOverlay');
const mobileMenuBtns = [
    document.getElementById('mobileMenuBtn'),
    document.getElementById('mobileMenuBtnChat')
];
const closeSidebarBtn = document.getElementById('closeSidebarBtn');

function openSidebar() {
    sidebar.classList.remove('-translate-x-full');
    sidebarOverlay.classList.remove('hidden');
    // Small timeout for opacity transition
    setTimeout(() => {
        sidebarOverlay.classList.add('opacity-100');
    }, 10);
    document.body.style.overflow = 'hidden'; // Prevent body scroll
}

function closeSidebar() {
    sidebar.classList.add('-translate-x-full');
    sidebarOverlay.classList.remove('opacity-100');
    setTimeout(() => {
        sidebarOverlay.classList.add('hidden');
    }, 300);
    document.body.style.overflow = '';
}

mobileMenuBtns.forEach(btn => btn?.addEventListener('click', openSidebar));
closeSidebarBtn?.addEventListener('click', closeSidebar);
sidebarOverlay?.addEventListener('click', closeSidebar);


// --- PRIVACY SHIELD INIT ---
// Create the overlay element dynamically
const privacyOverlay = document.createElement('div');
privacyOverlay.className = 'privacy-overlay';
privacyOverlay.innerHTML = `
    <svg class="w-16 h-16 mb-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"></path>
    </svg>
    <h2 class="text-2xl font-bold">Privacy Mode Active</h2>
    <p class="text-gray-400 mt-2">Content hidden while window is inactive or screenshot attempt detected.</p>
`;
document.body.appendChild(privacyOverlay);

// Event 1: Blur (User clicked away, e.g., to open Snipping Tool)
window.addEventListener('blur', () => {
    document.body.classList.add('privacy-active');
    document.title = "🔒 Secure Chat - Paused";
});

// Event 2: Focus (User came back)
window.addEventListener('focus', () => {
    document.body.classList.remove('privacy-active');
    document.title = "Secure Chat";
});

// Event 3: PrintScreen Key (Deterrent)
// UPDATED: Using keydown/keyup, preventing default, and logging to chat
let lastScreenshotTime = 0;

const handleScreenshotAttempt = async (e) => {
    if (e.key === 'PrintScreen') {
        // 1. Try to disable the default OS behavior (Browser dependent)
        e.preventDefault(); 
        e.stopPropagation();

        // 2. Immediately apply the Privacy Overlay
        document.body.classList.add('privacy-active');
        
        // 3. Attempt to clear clipboard (Ruins the screenshot if it was copied)
        try { 
            navigator.clipboard.writeText('Screenshots disabled by Secure Chat policy.'); 
        } catch(err) {
            console.log("Clipboard access denied or failed", err);
        }

        // 4. Notify Chat (Debounced to prevent spamming if key is held)
        const now = Date.now();
        if (now - lastScreenshotTime > 2000) {
            lastScreenshotTime = now;
            
            // A. Show local system warning
            addSystemMessage("⚠️ You attempted to take a screenshot. This action is logged.");

            // B. Notify the other user automatically
            if (selectedUser && sessionKey) {
                try {
                    const warningText = "📸 Peer attempted to take a screenshot!";
                    const encryptedData = await CryptoUtils.encryptMessage(sessionKey, warningText);
                    
                    socket.emit('private_message', {
                        senderId: currentUser.userId,
                        receiverId: selectedUser._id,
                        encryptedContent: encryptedData.content,
                        iv: encryptedData.iv
                    });
                } catch(err) { console.error("Failed to send screenshot warning", err); }
            }
        }

        // 5. Keep hidden for 1.5 seconds to ensure the overlay is seen, then restore
        setTimeout(() => {
            // Only unhide if the window is actually focused
            if (document.hasFocus()) {
                document.body.classList.remove('privacy-active');
            }
        }, 1500);
    }
};

document.addEventListener('keyup', handleScreenshotAttempt);
document.addEventListener('keydown', handleScreenshotAttempt); // Fires earlier than keyup
// ----------------------------

// --- WebRTC Variables ---
let localStream;
let remoteStream;
let peerConnection;
let iceCandidatesQueue = []; // Queue for candidates arriving before remote description

const rtcConfig = {
    iceServers: [
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ]
};
let isVideoCall = true;

// --- Helper Functions for UI ---

function getAvatarColor(username) {
    const colors = [
        'bg-red-500', 'bg-orange-500', 'bg-amber-500', 
        'bg-green-500', 'bg-emerald-500', 'bg-teal-500', 
        'bg-cyan-500', 'bg-blue-500', 'bg-indigo-500', 
        'bg-violet-500', 'bg-purple-500', 'bg-fuchsia-500', 
        'bg-pink-500', 'bg-rose-500'
    ];
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
        hash = username.charCodeAt(i) + ((hash << 5) - hash);
    }
    return colors[Math.abs(hash) % colors.length];
}

function createAvatar(username, size = "w-10 h-10", fontSize = "text-lg") {
    const initial = username.charAt(0).toUpperCase();
    const colorClass = getAvatarColor(username);
    return `<div class="${size} ${colorClass} rounded-full avatar-circle flex-shrink-0 ${fontSize}">${initial}</div>`;
}

// --- Initialization ---

socket.emit('join', currentUser.userId);

fetch(`/api/auth/users/${currentUser.userId}`)
    .then(res => res.json())
    .then(users => {
        const list = document.getElementById('userList');
        list.innerHTML = '';
        users.forEach(u => {
            const div = document.createElement('div');
            div.id = `user-list-item-${u._id}`;
            div.className = "flex items-center gap-3 p-3 rounded-xl cursor-pointer hover:bg-white/10 transition-all duration-200 animate-slide-in";
            div.innerHTML = `
                ${createAvatar(u.username)}
                <div class="flex flex-col">
                    <span class="font-medium text-gray-200">${u.username}</span>
                    <span class="text-xs text-gray-500 user-status-text">Click to chat</span>
                </div>
            `;
            div.onclick = () => {
                Array.from(list.children).forEach(c => c.classList.remove('bg-white/10', 'border-l-4', 'border-blue-500'));
                div.classList.add('bg-white/10', 'border-l-4', 'border-blue-500');
                selectUser(u);
            };
            list.appendChild(div);
        });
    });

// --- Core Logic ---

async function selectUser(user) {
    selectedUser = user;
    const isOnline = onlineUsersSet.has(user._id);

    // Auto-Close Sidebar on Mobile when user selected
    if (window.innerWidth < 768) {
        closeSidebar();
    }

    // Toggle Mobile Headers
    const defaultHeader = document.getElementById('defaultMobileHeader');
    const chatHeader = document.getElementById('chatHeader');
    if(defaultHeader) defaultHeader.classList.add('hidden');
    if(chatHeader) chatHeader.classList.remove('hidden');

    // Update Header with Avatar AND Status
    const header = document.getElementById('chatHeader');
    const headerContent = header.querySelector('.header-content');
    
    headerContent.innerHTML = `
        ${createAvatar(user.username, "w-10 h-10", "text-lg")}
        <div class="flex flex-col">
            <h3 class="font-bold text-lg leading-tight text-white">${user.username}</h3>
            <span id="chatStatusText" class="text-xs flex items-center gap-1 ${isOnline ? 'text-green-400' : 'text-gray-500'}">
                <span class="w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-green-400 animate-pulse' : 'bg-gray-500'}"></span>
                ${isOnline ? 'Online' : 'Offline'}
            </span>
        </div>
    `;

    // Add Call Buttons dynamically
    let callActions = header.querySelector('.call-actions');
    if (!callActions) {
        callActions = document.createElement('div');
        callActions.className = "call-actions flex gap-3";
        header.appendChild(callActions);
    }
    
    callActions.innerHTML = `
        <button onclick="startCall(false)" class="p-2 bg-gray-800 rounded-full hover:bg-gray-700 text-blue-400 transition" title="Voice Call">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"></path></svg>
        </button>
        <button onclick="startCall(true)" class="p-2 bg-gray-800 rounded-full hover:bg-gray-700 text-green-400 transition" title="Video Call">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
        </button>
    `;
    
    header.classList.remove('hidden');
    document.getElementById('inputArea').classList.remove('hidden');
    
    const msgArea = document.getElementById('messagesArea');
    msgArea.innerHTML = `
        <div class="flex flex-col items-center justify-center h-full text-gray-500 space-y-3 animate-fade-in">
            <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
            <p>Handshaking & Decrypting History...</p>
        </div>
    `;

    try {
        const myPrivKeyB64 = localStorage.getItem(`priv_key_${currentUser.username}`);
        const myPrivKey = await CryptoUtils.importPrivateKey(myPrivKeyB64);
        const theirPubKey = await CryptoUtils.importPublicKey(user.publicKey);
        sessionKey = await CryptoUtils.deriveSharedKey(myPrivKey, theirPubKey);
        
        msgArea.innerHTML = ''; 
        socket.emit('get_history', { userId1: currentUser.userId, userId2: user._id });

    } catch (err) {
        console.error(err);
        msgArea.innerHTML = `
            <div class="flex flex-col items-center justify-center h-full text-red-400 space-y-2">
                <svg class="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>
                <p>Encryption Error. Keys missing.</p>
            </div>`;
    }
}

function updateHeaderStatus() {
    if (!selectedUser) return;
    const isOnline = onlineUsersSet.has(selectedUser._id);
    const statusEl = document.getElementById('chatStatusText');
    
    if (statusEl) {
        statusEl.className = `text-xs flex items-center gap-1 ${isOnline ? 'text-green-400' : 'text-gray-500'}`;
        statusEl.innerHTML = `
            <span class="w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-green-400 animate-pulse' : 'bg-gray-500'}"></span>
            ${isOnline ? 'Online' : 'Offline'}
        `;
    }
}

function addSystemMessage(text) {
    const area = document.getElementById('messagesArea');
    const div = document.createElement('div');
    div.className = "w-full flex justify-center my-2 animate-fade-in";
    div.innerHTML = `
        <span class="bg-red-900/50 text-red-200 text-xs px-3 py-1 rounded-full border border-red-700/50 flex items-center gap-2">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>
            ${text}
        </span>
    `;
    area.appendChild(div);
    scrollToBottom();
}

// --- Chat Socket Listeners ---

socket.on('online_users_list', (users) => {
    onlineUsersSet = new Set(users);
    if(selectedUser) updateHeaderStatus();
});

socket.on('user_status', (data) => {
    if (data.status === 'online') {
        onlineUsersSet.add(data.userId);
    } else {
        onlineUsersSet.delete(data.userId);
    }
    
    if (selectedUser && selectedUser._id === data.userId) {
        updateHeaderStatus();
    }
});

socket.on('history_data', async (messages) => {
    const msgArea = document.getElementById('messagesArea');
    msgArea.innerHTML = '';
    const spacer = document.createElement('div');
    spacer.className = "h-4";
    msgArea.appendChild(spacer);

    for (const msg of messages) {
        await renderMessage(msg);
    }
    scrollToBottom();
});

socket.on('receive_message', async (data) => {
    if (selectedUser && data.senderId === selectedUser._id) {
        await renderMessage(data);
        scrollToBottom();
    }
});

socket.on('message_sent', async (data) => {
    if (selectedUser && data.receiverId === selectedUser._id) {
        await renderMessage(data); 
        scrollToBottom();
    }
});

socket.on('message_updated', async (data) => {
    const msgDiv = document.getElementById(`msg-${data.messageId}`);
    if (msgDiv) {
        let content = "Error decrypting";
        try {
            content = await CryptoUtils.decryptMessage(sessionKey, data.newIv, data.newEncryptedContent);
        } catch (e) { content = "🔒 [Unreadable]"; }
        
        const contentDiv = msgDiv.querySelector('.msg-content');
        contentDiv.innerText = content;
        
        if(!msgDiv.querySelector('.edited-tag')) {
            const tag = document.createElement('span');
            tag.className = "text-[10px] text-gray-300 ml-1 edited-tag opacity-75";
            tag.innerText = "(edited)";
            msgDiv.querySelector('.meta-row').prepend(tag);
        }
    }
});

socket.on('message_deleted', (data) => {
    const msgDiv = document.getElementById(`msg-${data.messageId}`);
    if (msgDiv) {
        msgDiv.classList.add('opacity-0', 'scale-95');
        setTimeout(() => msgDiv.remove(), 200);
    }
});

socket.on('reaction_updated', (data) => {
    const msgDiv = document.getElementById(`msg-${data.messageId}`);
    if(msgDiv) {
        renderReactions(msgDiv, data.reactions);
    }
});

// --- WebRTC Logic (Audio/Video) ---

async function startCall(video) {
    if (!selectedUser) return;
    isVideoCall = video;

    try {
        await setupLocalStream(video);
        
        // Show Call Modal
        document.getElementById('callModal').classList.remove('hidden');
        document.getElementById('callStatus').innerText = "Calling...";
        document.getElementById('callRemoteName').innerText = selectedUser.username;
        document.getElementById('callRemoteAvatar').innerText = selectedUser.username.charAt(0).toUpperCase();
        
        createPeerConnection();

        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);

        socket.emit('call_user', {
            offer: offer,
            to: selectedUser._id,
            senderId: currentUser.userId, // Send my ID so the receiver knows who is calling
            isVideo: video
        });

    } catch (err) {
        console.error("Error starting call:", err);
        alert("Could not access camera/microphone.\nEnsure you are using HTTPS and have allowed permissions.");
        endCall();
    }
}

async function setupLocalStream(video) {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({
            video: video,
            audio: true
        });
        
        const localVid = document.getElementById('localVideo');
        localVid.srcObject = localStream;
        localVid.muted = true; // Always mute local video to avoid echo
    } catch (e) {
        console.error("GetUserMedia Error:", e);
        throw e;
    }
}

function createPeerConnection() {
    iceCandidatesQueue = []; // Reset queue
    peerConnection = new RTCPeerConnection(rtcConfig);

    if (localStream) {
        localStream.getTracks().forEach(track => {
            peerConnection.addTrack(track, localStream);
        });
    }

    peerConnection.ontrack = (event) => {
        remoteStream = event.streams[0];
        const remoteVid = document.getElementById('remoteVideo');
        remoteVid.srcObject = remoteStream;
    };

    peerConnection.onicecandidate = (event) => {
        if (event.candidate && selectedUser) {
            socket.emit('ice_candidate', {
                candidate: event.candidate,
                to: selectedUser._id
            });
        }
    };

    peerConnection.onconnectionstatechange = () => {
        const state = peerConnection.connectionState;
        console.log("WebRTC Connection State:", state);
        if(state === 'connected') document.getElementById('callStatus').innerText = "Connected";
        if(state === 'failed') {
            document.getElementById('callStatus').innerText = "Connection Failed (Firewall/NAT)";
            alert("Connection failed. If you are on different networks, a TURN server is required.");
        }
    };
}

// --- WebRTC Signaling Listeners ---

socket.on('call_made', async (data) => {
    // If already in a call, busy
    if (peerConnection) {
        socket.emit('reject_call', { to: data.senderId });
        return;
    }

    selectedUser = { _id: data.senderId, username: "Incoming Caller" }; // Simplified caller context
    isVideoCall = data.isVideo;

    // Small delay to ensure UI updates before alert (sometimes alert blocks rendering)
    setTimeout(async () => {
        const accept = confirm(`Incoming ${data.isVideo ? 'Video' : 'Audio'} Call. Accept?`);
        
        if (accept) {
            document.getElementById('callModal').classList.remove('hidden');
            document.getElementById('callStatus').innerText = "Connecting...";
            document.getElementById('callRemoteName').innerText = "Caller";

            try {
                await setupLocalStream(data.isVideo);
                createPeerConnection();

                // 1. Set Remote Description
                await peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
                
                // 2. Create and Set Local Answer
                const answer = await peerConnection.createAnswer();
                await peerConnection.setLocalDescription(answer);

                // 3. Send Answer
                socket.emit('make_answer', {
                    answer: answer,
                    to: data.senderId
                });

                // 4. Process Queued ICE Candidates (Fix for race condition)
                processIceQueue();

            } catch (err) {
                console.error("Error accepting call:", err);
                endCall();
            }
        } else {
            socket.emit('reject_call', { to: data.senderId });
        }
    }, 100);
});

socket.on('answer_made', async (data) => {
    await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
    processIceQueue(); // Process any candidates that arrived before answer
});

socket.on('ice_candidate', async (data) => {
    if (!peerConnection) return;

    // Fix: If remote description isn't set yet, queue the candidate
    if (!peerConnection.remoteDescription) {
        iceCandidatesQueue.push(data.candidate);
    } else {
        try {
            await peerConnection.addIceCandidate(data.candidate);
        } catch (e) { console.error("Error adding ice candidate", e); }
    }
});

function processIceQueue() {
    if (!peerConnection || !peerConnection.remoteDescription) return;
    
    while (iceCandidatesQueue.length > 0) {
        const candidate = iceCandidatesQueue.shift();
        peerConnection.addIceCandidate(candidate).catch(e => console.error(e));
    }
}

socket.on('call_rejected', () => {
    alert("User rejected the call.");
    endCall();
});

socket.on('call_ended', () => {
    endCall();
});

function endCall() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    // STOP CAMERA/MIC HARDWARE
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    if (remoteStream) remoteStream = null;

    document.getElementById('callModal').classList.add('hidden');
    const localVid = document.getElementById('localVideo');
    const remoteVid = document.getElementById('remoteVideo');
    if(localVid) localVid.srcObject = null;
    if(remoteVid) remoteVid.srcObject = null;
    
    if (selectedUser) {
        socket.emit('hangup_call', { to: selectedUser._id });
    }
    iceCandidatesQueue = [];
}

function toggleMute() {
    if (!localStream) return;
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        const btn = document.getElementById('btnMute');
        if(audioTrack.enabled) {
            btn.classList.remove('bg-red-500');
            btn.classList.add('bg-gray-700/80');
        } else {
            btn.classList.remove('bg-gray-700/80');
            btn.classList.add('bg-red-500');
        }
    }
}

function toggleVideo() {
    if (!localStream) return;
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        const btn = document.getElementById('btnCam');
        if(videoTrack.enabled) {
            btn.classList.remove('bg-red-500');
            btn.classList.add('bg-gray-700/80');
        } else {
            btn.classList.remove('bg-gray-700/80');
            btn.classList.add('bg-red-500');
        }
    }
}

// --- Message Sending ---

document.getElementById('messageForm').onsubmit = async (e) => {
    e.preventDefault();
    const input = document.getElementById('msgInput');
    const text = input.value.trim();
    if (!text || !selectedUser) return;
    
    const encryptedData = await CryptoUtils.encryptMessage(sessionKey, text);

    if (editingMessageId) {
        socket.emit('edit_message', {
            messageId: editingMessageId,
            senderId: currentUser.userId,
            newEncryptedContent: encryptedData.content,
            newIv: encryptedData.iv
        });
        cancelEdit();
    } else {
        socket.emit('private_message', {
            senderId: currentUser.userId,
            receiverId: selectedUser._id,
            encryptedContent: encryptedData.content,
            iv: encryptedData.iv
        });
    }
    input.value = '';
    input.focus();
};

async function renderMessage(msg) {
    const isMe = msg.senderId === currentUser.userId;
    const alignClass = isMe ? 'items-end' : 'items-start';
    
    const bubbleStyle = isMe 
        ? 'bg-gradient-to-br from-blue-600 to-blue-700 text-white rounded-tr-none' 
        : 'bg-gradient-to-br from-gray-700 to-gray-800 text-gray-100 rounded-tl-none';
    
    let content = "Error decrypting";
    try {
        content = await CryptoUtils.decryptMessage(sessionKey, msg.iv, msg.encryptedContent);
    } catch (e) {
        content = "🔒 [Unreadable Message]";
    }

    const wrapper = document.createElement('div');
    wrapper.id = `msg-${msg._id}`;
    wrapper.className = `w-full flex ${isMe ? 'justify-end' : 'justify-start'} animate-fade-in group mb-1`;
    
    let avatarHTML = '';
    if (!isMe) {
        avatarHTML = `<div class="mr-2 mb-1 self-end hidden md:block">${createAvatar(selectedUser.username, "w-8 h-8", "text-xs")}</div>`;
    }

    wrapper.innerHTML = `
        ${avatarHTML}
        <div class="flex flex-col ${alignClass} max-w-[75%] md:max-w-[60%]">
            <div class="message-bubble p-3 rounded-2xl shadow-md ${bubbleStyle} cursor-pointer relative">
                <div class="break-words msg-content leading-relaxed text-[15px]">${escapeHtml(content)}</div>
                <div class="meta-row flex justify-end items-center mt-1 gap-1 opacity-70 group-hover:opacity-100 transition-opacity">
                        ${msg.isEdited ? '<span class="text-[10px] text-gray-300 edited-tag">(edited)</span>' : ''}
                    <span class="text-[10px]">${new Date(msg.timestamp).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                </div>
            </div>
            <div class="reactions-container flex gap-1 flex-wrap px-1 mt-1"></div>
        </div>
    `;

    wrapper.oncontextmenu = (e) => {
        showContextMenu(e, msg._id, isMe); 
        return false; 
    };

    renderReactions(wrapper, msg.reactions);
    document.getElementById('messagesArea').appendChild(wrapper);
}

function renderReactions(msgDiv, reactions) {
    const container = msgDiv.querySelector('.reactions-container');
    container.innerHTML = '';
    if(!reactions || reactions.length === 0) return;

    const counts = {};
    reactions.forEach(r => { counts[r.emoji] = (counts[r.emoji] || 0) + 1; });

    for (const [emoji, count] of Object.entries(counts)) {
        const span = document.createElement('span');
        span.className = "reaction-bubble cursor-pointer select-none animate-fade-in";
        span.innerText = `${emoji} ${count > 1 ? count : ''}`;
        container.appendChild(span);
    }
}

// --- Context Menu Functions ---

function showContextMenu(e, msgId, isOwner) {
    e.preventDefault();
    contextMessageId = msgId;
    const menu = document.getElementById('contextMenu');
    
    const editBtn = document.getElementById('btnEdit');
    const deleteBtn = document.getElementById('btnDelete');

    editBtn.style.display = isOwner ? 'block' : 'none'; 
    deleteBtn.style.display = isOwner ? 'block' : 'none'; 
    
    let x = e.pageX;
    let y = e.pageY;
    if (x + 200 > window.innerWidth) x = window.innerWidth - 210;
    if (y + 200 > window.innerHeight) y = window.innerHeight - 210;

    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.classList.remove('hidden');
}

function hideContextMenu() {
    document.getElementById('contextMenu').classList.add('hidden');
}

function triggerDelete() {
    if(contextMessageId) {
        socket.emit('delete_message', { messageId: contextMessageId, senderId: currentUser.userId });
    }
    hideContextMenu();
}

function triggerEdit() {
    if(contextMessageId) {
        const msgDiv = document.getElementById(`msg-${contextMessageId}`);
        const content = msgDiv.querySelector('.msg-content').innerText;
        
        editingMessageId = contextMessageId;
        const input = document.getElementById('msgInput');
        input.value = content;
        input.focus();
        document.getElementById('editBanner').classList.remove('hidden');
    }
    hideContextMenu();
}

function cancelEdit() {
    editingMessageId = null;
    document.getElementById('msgInput').value = '';
    document.getElementById('editBanner').classList.add('hidden');
}

function triggerReaction(emoji) {
    if(contextMessageId) {
        socket.emit('add_reaction', { messageId: contextMessageId, userId: currentUser.userId, emoji });
    }
    hideContextMenu();
}

function scrollToBottom() {
    const area = document.getElementById('messagesArea');
    if (!area) return;
    
    // Force extra padding to ensure the last message clears the floating input box
    area.style.paddingBottom = '150px'; 
    
    // Small timeout to allow DOM rendering before scrolling
    setTimeout(() => {
        area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
    }, 50);
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function logout() {
    localStorage.removeItem('chat_user');
    window.location.href = 'index.html';
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('#contextMenu')) {
        hideContextMenu();
    }
});