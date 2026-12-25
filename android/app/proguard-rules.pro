# Keep JavascriptInterface bridge methods intact under R8 minification
-keepattributes JavascriptInterface
-keepattributes *Annotation*

-keepclassmembers class com.prajwal.spendtrackpro.** {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.prajwal.spendtrackpro.SpendTrackBridge { *; }

# Keep ML Kit bundled text recognition classes
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_text_common.** { *; }
-dontwarn com.google.android.gms.**
-dontwarn javax.annotation.**

# Keep PDFBox-Android classes & character encodings
-keep class com.tom_roush.pdfbox.** { *; }
-keep class com.tom_roush.fontbox.** { *; }
-dontwarn com.tom_roush.**
-dontwarn org.bouncycastle.**
