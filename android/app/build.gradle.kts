import java.net.URI

plugins {
    id("com.android.application")
}

fun property(name: String) = providers.gradleProperty(name).get()

val url = URI(property("splinceUrl").trimEnd('/'))
require(url.scheme == "https" && url.host != null && url.path.isEmpty()) {
    "splinceUrl must look like https://splince.example.com"
}

// Release builds are signed only if the keystore is given through the environment.
val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "com.maltasphere.splince"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.maltasphere.splince"
        minSdk = 26
        targetSdk = 37
        versionCode = property("splinceVersionCode").toInt()
        versionName = property("splinceVersion")

        manifestPlaceholders["url"] = url.toString()
        manifestPlaceholders["host"] = url.host
        // The app's side of the link between app and website; assetlinks.json is the other side.
        resValue(
            "string",
            "asset_statements",
            """[{\"relation\":[\"delegate_permission/common.handle_all_urls\"],\"target\":{\"namespace\":\"web\",\"site\":\"$url\"}}]""",
        )
    }

    buildFeatures {
        resValues = true
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
