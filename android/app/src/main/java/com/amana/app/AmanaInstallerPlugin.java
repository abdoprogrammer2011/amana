package com.amana.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

@CapacitorPlugin(name = "AmanaInstaller")
public class AmanaInstallerPlugin extends Plugin {
    @PluginMethod
    public void installApk(PluginCall call) {
        String filePath = call.getString("filePath");
        if (filePath == null || filePath.isEmpty()) {
            call.reject("Missing APK path", "INVALID_APK_PATH");
            return;
        }

        Uri fileUri = Uri.parse(filePath);
        File apk = new File(fileUri.getPath() == null ? "" : fileUri.getPath());
        try {
            String cachePath = getContext().getCacheDir().getCanonicalPath() + File.separator;
            String apkPath = apk.getCanonicalPath();
            if (!apkPath.startsWith(cachePath) || !apk.isFile() || !apkPath.endsWith(".apk")) {
                call.reject("APK must be a file in the application cache", "INVALID_APK_PATH");
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settings);
                call.reject("Allow installs from Amana, then tap install again", "INSTALL_PERMISSION_REQUIRED");
                return;
            }

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apk
            );
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(contentUri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(install);
            call.resolve();
        } catch (Exception exception) {
            call.reject("Unable to open Android package installer", "INSTALLER_UNAVAILABLE", exception);
        }
    }
}
