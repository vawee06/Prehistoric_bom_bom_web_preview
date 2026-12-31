plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.prehistorictribes.nativeapp"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.prehistorictribes.nativeapp"
        minSdk = 24
        targetSdk = 34
        versionCode = 2
        versionName = "1.1.0-native-hd"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // Pure Android SDK + Kotlin stdlib — zero heavy framework overhead, tiny fast APK
}
