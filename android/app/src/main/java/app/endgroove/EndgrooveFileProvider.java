package app.endgroove;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/**
 * Lightweight zero-dependency ContentProvider that safely exposes only files
 * inside app cache subdirectories ("camera/" and "shared/") for Android camera
 * captures, CSV shelf exports, and Instagram Story PNG card sharing.
 */
public class EndgrooveFileProvider extends ContentProvider {

    private static final String[] DEFAULT_COLUMNS = new String[]{
            OpenableColumns.DISPLAY_NAME,
            OpenableColumns.SIZE
    };

    public static Uri getUriForCacheFile(Context context, String subdir, String filename) {
        String authority = context.getPackageName() + ".fileprovider";
        return new Uri.Builder()
                .scheme("content")
                .authority(authority)
                .appendPath(subdir)
                .appendPath(filename)
                .build();
    }

    public static File getCacheFile(Context context, String subdir, String filename) throws IOException {
        if (!"camera".equals(subdir) && !"shared".equals(subdir)) {
            throw new SecurityException("Unsupported cache directory: " + subdir);
        }
        String safeName = filename.replaceAll("[^A-Za-z0-9._-]", "_");
        if (safeName.isEmpty() || safeName.startsWith(".")) {
            safeName = "file_" + System.currentTimeMillis();
        }
        File dir = new File(context.getCacheDir(), subdir);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Unable to create cache dir: " + dir);
        }
        File target = new File(dir, safeName).getCanonicalFile();
        File canonicalDir = dir.getCanonicalFile();
        if (!target.getPath().startsWith(canonicalDir.getPath() + File.separator)) {
            throw new SecurityException("Path escapes allowed cache directory");
        }
        return target;
    }

    private File resolveUriToFile(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null || uri == null) {
            throw new FileNotFoundException("Invalid context or URI");
        }
        java.util.List<String> segs = uri.getPathSegments();
        if (segs == null || segs.size() != 2) {
            throw new FileNotFoundException("Invalid provider URI path");
        }
        try {
            return getCacheFile(ctx, segs.get(0), segs.get(1));
        } catch (Exception e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveUriToFile(uri);
        int fileMode = ParcelFileDescriptor.parseMode(mode);
        if ((fileMode & ParcelFileDescriptor.MODE_WRITE_ONLY) != 0
                || (fileMode & ParcelFileDescriptor.MODE_READ_WRITE) != 0) {
            fileMode |= ParcelFileDescriptor.MODE_CREATE;
        }
        return ParcelFileDescriptor.open(file, fileMode);
    }

    @Override
    public String getType(Uri uri) {
        String name = uri != null ? uri.getLastPathSegment() : "";
        if (name == null) return "application/octet-stream";
        String lower = name.toLowerCase();
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".csv")) return "text/csv";
        if (lower.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file;
        try {
            file = resolveUriToFile(uri);
        } catch (FileNotFoundException e) {
            return new MatrixCursor(DEFAULT_COLUMNS, 0);
        }
        String[] cols = (projection != null && projection.length > 0) ? projection : DEFAULT_COLUMNS;
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                row[i] = file.getName();
            } else if (OpenableColumns.SIZE.equals(cols[i])) {
                row[i] = file.length();
            }
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Insert not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        try {
            File file = resolveUriToFile(uri);
            return file.delete() ? 1 : 0;
        } catch (FileNotFoundException e) {
            return 0;
        }
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Update not supported");
    }
}
