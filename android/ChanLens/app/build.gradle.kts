plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.keal.chanlens"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.keal.chanlens"
        minSdk = 26
        targetSdk = 34
        versionCode = 60
        versionName = "2.6.3"
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    // 网页资源放在 assets，不做 aapt 压缩，避免 WebView 读取异常
    androidResources {
        noCompress += setOf("html", "js", "css", "json")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
        }
    }
}

dependencies {
    // 唯一的三方依赖：原生网络层，用于绕开 WebView 的 CORS 限制
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
