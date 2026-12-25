import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}

android {
    namespace = "com.prajwal.spendtrackpro"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.prajwal.spendtrackpro"
        minSdk = 24
        targetSdk = 35
        versionCode = 120
        versionName = "1.2.0"
    }

    val ksPath = keystoreProps.getProperty("storeFile") ?: System.getenv("SPENDTRACK_KEYSTORE_PATH")
    val hasReleaseSigning = !ksPath.isNullOrBlank() && rootProject.file(ksPath).exists()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(ksPath!!)
                storePassword = keystoreProps.getProperty("storePassword") ?: System.getenv("SPENDTRACK_KEYSTORE_PASSWORD")
                keyAlias = keystoreProps.getProperty("keyAlias") ?: System.getenv("SPENDTRACK_KEY_ALIAS")
                keyPassword = keystoreProps.getProperty("keyPassword") ?: System.getenv("SPENDTRACK_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            isDebuggable = true
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
        resources {
            excludes += setOf(
                "META-INF/AL2.0",
                "META-INF/LGPL2.1"
            )
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.12.4")
    implementation("androidx.webkit:webkit:1.15.0")
    // Native digital PDF text & coordinate extraction (zero OCR errors on digital PhonePe/GPay PDFs)
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")
    // Bundled 100% offline on-device OCR for screenshots & scanned image-only PDFs
    implementation("com.google.mlkit:text-recognition:16.0.1")
}
