const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('./models/User');

// Connect to DB
mongoose.connect('mongodb://localhost:27017/chat-e2ee', {
  useNewUrlParser: true,
  useUnifiedTopology: true
});

const seedUsers = [
  { username: 'user', password: 'password123' },
  { username: 'user2', password: 'password123' },
  { username: 'user3', password: 'password123' }
];

// Note: In a real scenario, we need the Client to generate keys.
// For this seeder to work with our E2EE logic, we will generate dummy ECDH keys.
// In production, users must register via the UI to generate valid browser-compatible keys.
const { generateKeyPairSync } = require('crypto');

const importData = async () => {
  try {
    await User.deleteMany(); // Clear existing users

    for (const u of seedUsers) {
      // Generate server-side keys for seed users (simulating client generation)
      // We are using P-256 curve which fits Web Crypto API
      const { publicKey, privateKey } = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });

      // IMPORTANT: In a real app, the private key is NEVER sent to the server.
      // This seeder is just for testing. Real users should use the Register page.
      // We will create a "dummy" public key string for the seeder.
      // NOTE: Seeded users won't be able to chat because their Private Key 
      // isn't in your browser's LocalStorage. 
      // **PLEASE REGISTER NEW USERS VIA THE UI TO TEST CHAT.**
      
      const hashedPassword = await bcrypt.hash(u.password, 10);
      
      await User.create({
        username: u.username,
        password: hashedPassword,
        publicKey: "dummy_key_use_register_ui_to_get_real_keys" 
      });
    }

    console.log('Data Seeded! Note: Seeded users are for display only. Register new users to test E2EE.');
    process.exit();
  } catch (error) {
    console.error('Error with data import', error);
    process.exit(1);
  }
};

importData();