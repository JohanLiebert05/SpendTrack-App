# Keep JavascriptInterface bridge methods intact under R8 minification
-keepattributes JavascriptInterface
-keepattributes *Annotation*

-keepclassmembers class com.prajwal.spendtrackpro.** {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.prajwal.spendtrackpro.SpendTrackBridge { *; }
