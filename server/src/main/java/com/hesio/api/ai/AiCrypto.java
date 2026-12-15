package com.hesio.api.ai;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;

/**
 * AES-256-GCM envelope for project-scoped custom AI API keys.
 * The database only ever stores {@code v1:<base64(iv||ciphertext||tag)>}; plaintext keys are
 * returned to the owner in masked form and never written to audit logs.
 */
@Component
public class AiCrypto {
    private static final int IV_LEN = 12;
    private static final int TAG_BITS = 128;

    private final SecureRandom random = new SecureRandom();
    private final SecretKeySpec key;

    public AiCrypto(@Value("${hesio.ai.secret:hesio-dev-ai-secret}") String secret) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(secret.getBytes(StandardCharsets.UTF_8));
            this.key = new SecretKeySpec(digest, "AES");
        } catch (Exception e) {
            throw new IllegalStateException("cannot initialise AI key cipher", e);
        }
    }

    public String encrypt(String plain) {
        if (plain == null || plain.isEmpty()) return null;
        try {
            byte[] iv = new byte[IV_LEN];
            random.nextBytes(iv);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            byte[] out = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(ct, 0, out, iv.length, ct.length);
            return "v1:" + Base64.getEncoder().encodeToString(out);
        } catch (Exception e) {
            throw new IllegalStateException("无法加密 API Key", e);
        }
    }

    /** Returns the plaintext, or null when the envelope cannot be decoded (e.g. server secret rotated). */
    public String decrypt(String enc) {
        if (enc == null || enc.isEmpty()) return null;
        try {
            String raw = enc.startsWith("v1:") ? enc.substring(3) : enc;
            byte[] all = Base64.getDecoder().decode(raw);
            if (all.length <= IV_LEN) return null;
            byte[] iv = Arrays.copyOfRange(all, 0, IV_LEN);
            byte[] ct = Arrays.copyOfRange(all, IV_LEN, all.length);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            return new String(c.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    public static String mask(String key) {
        if (key == null || key.isEmpty()) return null;
        if (key.length() <= 8) return "••••••••";
        return key.substring(0, 3) + "••••••" + key.substring(key.length() - 4);
    }
}
