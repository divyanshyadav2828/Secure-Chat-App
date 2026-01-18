// --- End-to-End Encryption Helpers using Web Crypto API ---

const CryptoUtils = {
  // --- EXISTING ECDH FUNCTIONS ---

  generateKeyPair: async () => {
    return await window.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey"]
    );
  },

  exportKey: async (key) => {
    const exported = await window.crypto.subtle.exportKey("spki", key);
    return btoa(String.fromCharCode(...new Uint8Array(exported)));
  },
  
  exportPrivateKey: async (key) => {
     const exported = await window.crypto.subtle.exportKey("pkcs8", key);
     return btoa(String.fromCharCode(...new Uint8Array(exported)));
  },

  importPublicKey: async (base64Key) => {
    const binaryDer = Uint8Array.from(atob(base64Key), c => c.charCodeAt(0));
    return await window.crypto.subtle.importKey(
      "spki",
      binaryDer,
      { name: "ECDH", namedCurve: "P-256" },
      true,
      []
    );
  },

  importPrivateKey: async (base64Key) => {
    const binaryDer = Uint8Array.from(atob(base64Key), c => c.charCodeAt(0));
    return await window.crypto.subtle.importKey(
      "pkcs8",
      binaryDer,
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey"]
    );
  },

  deriveSharedKey: async (privateKey, publicKey) => {
    return await window.crypto.subtle.deriveKey(
      { name: "ECDH", public: publicKey },
      privateKey,
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
  },

  encryptMessage: async (sharedKey, text) => {
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(text);
    
    const ciphertext = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv },
      sharedKey,
      encoded
    );

    return {
      iv: btoa(String.fromCharCode(...iv)),
      content: btoa(String.fromCharCode(...new Uint8Array(ciphertext)))
    };
  },

  decryptMessage: async (sharedKey, ivBase64, contentBase64) => {
    try {
      const iv = Uint8Array.from(atob(ivBase64), c => c.charCodeAt(0));
      const content = Uint8Array.from(atob(contentBase64), c => c.charCodeAt(0));

      const decrypted = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv },
        sharedKey,
        content
      );

      return new TextDecoder().decode(decrypted);
    } catch (e) {
      console.error("Decryption failed:", e);
      return "[Encrypted Message - Key Missing]";
    }
  },

  // --- NEW: PASSWORD BASED KEY WRAPPING ---

  // Helper: Turn a password string into a Key for encryption
  deriveKeyFromPassword: async (password, salt) => {
    const enc = new TextEncoder();
    const keyMaterial = await window.crypto.subtle.importKey(
      "raw", 
      enc.encode(password), 
      "PBKDF2", 
      false, 
      ["deriveKey"]
    );
    
    return await window.crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: salt, iterations: 100000, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  },

  // Encrypt the Private Key using the Password
  encryptPrivateKeyWithPassword: async (privateKey, password) => {
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const passwordKey = await CryptoUtils.deriveKeyFromPassword(password, salt);

    // Export private key to bits
    const privateKeyData = await window.crypto.subtle.exportKey("pkcs8", privateKey);

    // Encrypt it
    const encryptedData = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv },
      passwordKey,
      privateKeyData
    );

    // Bundle everything together (Salt + IV + Ciphertext)
    const bundle = {
      salt: btoa(String.fromCharCode(...salt)),
      iv: btoa(String.fromCharCode(...iv)),
      data: btoa(String.fromCharCode(...new Uint8Array(encryptedData)))
    };
    
    return JSON.stringify(bundle);
  },

  // Decrypt the Private Key using the Password
  decryptPrivateKeyWithPassword: async (encryptedBundleStr, password) => {
    const bundle = JSON.parse(encryptedBundleStr);
    const salt = Uint8Array.from(atob(bundle.salt), c => c.charCodeAt(0));
    const iv = Uint8Array.from(atob(bundle.iv), c => c.charCodeAt(0));
    const data = Uint8Array.from(atob(bundle.data), c => c.charCodeAt(0));

    const passwordKey = await CryptoUtils.deriveKeyFromPassword(password, salt);

    const decryptedData = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv },
      passwordKey,
      data
    );

    // Import back to a usable CryptoKey
    return await window.crypto.subtle.importKey(
      "pkcs8",
      decryptedData,
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey"]
    );
  }
};