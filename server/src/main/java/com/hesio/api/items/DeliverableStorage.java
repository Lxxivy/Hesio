package com.hesio.api.items;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * FR-17 成果附件本地存储。数据库只保存随机存储键与 SHA-256，原始文件名从不参与路径拼接。
 * 默认目录 {@code ./data/files/deliverables}（相对 server 工作目录），生产可用 HESIO_FILES_DIR 覆盖。
 */
@Component
public class DeliverableStorage {
    public static final long MAX_BYTES = 20L * 1024L * 1024L;
    private static final Pattern KEY = Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.bin$");

    private final Path root;

    public DeliverableStorage(@Value("${hesio.files.dir:./data/files}") String dir) {
        this.root = Paths.get(dir).toAbsolutePath().normalize();
    }

    public record StoredFile(String key, long size, String sha256) {}

    private Path directory() {
        Path directory = root.resolve("deliverables");
        try {
            Files.createDirectories(directory);
        } catch (IOException e) {
            throw new IllegalStateException("无法初始化成果附件目录", e);
        }
        return directory;
    }

    /**
     * 流式写入随机文件并同时计算 SHA-256。调用方必须校验大小上限；这里再次拒绝超过 MAX_BYTES 的流。
     */
    public StoredFile store(InputStream input) {
        Path directory = directory();
        String key = UUID.randomUUID() + ".bin";
        Path target = directory.resolve(key);
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
        long total = 0;
        byte[] buffer = new byte[8192];
        try (InputStream in = new DigestInputStream(input, digest);
             OutputStream out = Files.newOutputStream(target, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_BYTES) {
                    throw new IOException("deliverable file exceeds size limit");
                }
                out.write(buffer, 0, read);
            }
        } catch (IOException e) {
            try {
                Files.deleteIfExists(target);
            } catch (IOException ignored) {
                // 失败清理尽力而为，原始异常仍需上报。
            }
            if (e instanceof FileAlreadyExistsException) throw new IllegalStateException("成果附件存储冲突", e);
            if (e.getMessage() != null && e.getMessage().contains("size limit")) {
                throw new IllegalStateException("deliverable file exceeds size limit", e);
            }
            throw new IllegalStateException("成果附件写入失败", e);
        }
        return new StoredFile(key, total, HexFormat.of().formatHex(digest.digest()));
    }

    public Resource load(String key) throws IOException {
        if (key == null || !KEY.matcher(key).matches()) throw new IOException("invalid storage key");
        Path file = root.resolve("deliverables").resolve(key).normalize();
        if (!file.startsWith(root) || !Files.isRegularFile(file)) throw new IOException("stored file missing");
        return new FileSystemResource(file);
    }

    public void delete(String key) {
        if (key == null || !KEY.matcher(key).matches()) return;
        try {
            Files.deleteIfExists(root.resolve("deliverables").resolve(key).normalize());
        } catch (IOException ignored) {
            // 回滚清理失败不能覆盖原始业务异常；孤立文件永不对外可读。
        }
    }
}
