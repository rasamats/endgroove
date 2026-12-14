# Keep Android WebView @JavascriptInterface bridge methods for window.EndgrooveAndroid
-keepattributes *Annotation*
-keepclassmembers class app.endgroove.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep public class app.endgroove.MainActivity$AndroidBridge {
    public *;
}

# Keep Manifest-referenced Activity and ContentProvider entry points
-keep public class app.endgroove.MainActivity
-keep public class app.endgroove.EndgrooveFileProvider
