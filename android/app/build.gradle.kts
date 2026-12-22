plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Updates install over the previous version only when signed with the same key.
// The key comes from a GitHub secret (see .github/workflows/android.yml).
val keystore: String? = System.getenv("KEYSTORE_FILE")?.takeIf { file(it).exists() }

android {
    namespace = "com.morthemerrier.koalas"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.morthemerrier.koalas"
        minSdk = 29
        targetSdk = 34
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.$versionCode"
        ndk { abiFilters += "arm64-v8a" }
    }
    signingConfigs {
        if (keystore != null) create("family") {
            storeFile = file(keystore)
            storePassword = System.getenv("KEYSTORE_PASSWORD")
            keyAlias = "koalas"
            keyPassword = System.getenv("KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (keystore != null) "family" else "debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint { checkReleaseBuilds = false }
}

dependencies {
    // Vosk: recognizes the wake phrase on the phone itself, with no account
    implementation("net.java.dev.jna:jna:5.13.0@aar")
    implementation("com.alphacephei:vosk-android:0.3.47@aar")
}
