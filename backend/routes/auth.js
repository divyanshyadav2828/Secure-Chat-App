const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const User = require('../models/User');

// Register
router.post('/register', async (req, res) => {
  try {
    // Now receiving encryptedPrivateKey
    const { username, password, publicKey, encryptedPrivateKey } = req.body;
    
    const hashedPassword = await bcrypt.hash(password, 10);
    
    const user = new User({ 
      username, 
      password: hashedPassword, 
      publicKey,
      encryptedPrivateKey 
    });
    
    await user.save();
    res.status(201).json({ message: 'User created', userId: user._id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Login
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await User.findOne({ username });
    if (!user) return res.status(400).json({ error: 'User not found' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });

    // Return the Encrypted Private Key so the client can decrypt it
    res.json({ 
      userId: user._id, 
      username: user.username,
      publicKey: user.publicKey,
      encryptedPrivateKey: user.encryptedPrivateKey 
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get All Users (excluding current user)
router.get('/users/:currentUserId', async (req, res) => {
  try {
    const users = await User.find({ _id: { $ne: req.params.currentUserId } }).select('username publicKey');
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;