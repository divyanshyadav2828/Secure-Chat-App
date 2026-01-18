const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true }, // Hashed password for authentication
  publicKey: { type: String, required: true }, // For other users to verify/encrypt
  encryptedPrivateKey: { type: String, required: true }, // Encrypted backup of private key
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('User', UserSchema);