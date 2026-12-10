import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val syncWebAssets by tasks.registering(Sync::class) {
    val webRoot = rootProject.projectDir.parentFile
    from(webRoot) {
        include(
            "index.html",
            "offline.html",
            "favicon.ico",
            "manifest.json",
            "manifest.webmanifest",
            "css/**",
            "js/**",
            "assets/**"
        )
    }
    into(layout.projectDirectory.dir("src/main/assets/www"))
}

tasks.named("preBuild").configure {
    dependsOn(syncWebAssets)
}

android {
    namespace = "com.voxflow.android"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.voxflow.android"
        minSdk = 26
        targetSdk = 34
        versionCode = 142
        versionName = "1.4.2-android"
    }

    signingConfigs {
        val ksPath = System.getenv("VOXFLOW_KEYSTORE_FILE")
        if (!ksPath.isNullOrBlank() && File(ksPath).exists()) {
            create("release") {
                storeFile = File(ksPath)
                storePassword = System.getenv("VOXFLOW_KEYSTORE_PASSWORD") ?: "voxflow123"
                keyAlias = System.getenv("VOXFLOW_KEY_ALIAS") ?: "voxflow"
                keyPassword = System.getenv("VOXFLOW_KEY_PASSWORD") ?: "voxflow123"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            val releaseSigning = signingConfigs.findByName("release")
            signingConfig = releaseSigning ?: signingConfigs.getByName("debug")
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
