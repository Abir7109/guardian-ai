import com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy
import java.util.Properties

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.google.devtools.ksp)
  alias(libs.plugins.google.services)
}

val localProperties = Properties().apply {
  val file = rootProject.file("local.properties")
  if (file.exists()) {
    file.inputStream().use { load(it) }
  }
}

fun localOrEnv(localKey: String, envKey: String): String? =
  localProperties.getProperty(localKey)?.takeIf { it.isNotBlank() }
    ?: System.getenv(envKey)?.takeIf { it.isNotBlank() }

fun buildConfigString(value: String): String =
  "\"" + value
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\r", "")
    .replace("\n", "\\n") + "\""

val prefilledAdminEmail =
  localOrEnv("guardian.temp.admin.email", "GUARDIAN_TEMP_ADMIN_EMAIL") ?: ""
val prefilledAdminPassword =
  localOrEnv("guardian.temp.admin.password", "GUARDIAN_TEMP_ADMIN_PASSWORD") ?: ""

val debugBackendUrl =
  localOrEnv("guardian.backend.url.debug", "GUARDIAN_BACKEND_URL_DEBUG") ?: "http://10.0.2.2:8000"
val releaseBackendUrl =
  localOrEnv("guardian.backend.url.release", "GUARDIAN_BACKEND_URL_RELEASE")
    ?: "https://guardian-api-edy8.onrender.com"
if (releaseBackendUrl.contains("ngrok", ignoreCase = true) ||
  !releaseBackendUrl.startsWith("https://")
) {
  throw GradleException(
    "guardian.backend.url.release must be a stable HTTPS origin: $releaseBackendUrl",
  )
}

android {
  namespace = "com.aistudio.guardianai.admin"
  compileSdk { version = release(36) { minorApiLevel = 1 } }

  defaultConfig {
    applicationId = "com.aistudio.guardianai.admin"
    minSdk = 24
    targetSdk = 36
    versionCode = 3
    versionName = "0.1.2"

    buildConfigField("String", "PREFILLED_ADMIN_EMAIL", buildConfigString(prefilledAdminEmail))
    buildConfigField("String", "PREFILLED_ADMIN_PASSWORD", buildConfigString(prefilledAdminPassword))

    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }

  signingConfigs {
    create("release") {
      val keystorePath = localOrEnv("guardian.keystore.path", "KEYSTORE_PATH")
        ?: "${rootDir}/my-upload-key.jks"
      storeFile = file(keystorePath)
      storePassword = localOrEnv("guardian.keystore.storePassword", "STORE_PASSWORD")
      keyAlias = localOrEnv("guardian.keystore.keyAlias", "KEY_ALIAS") ?: "upload"
      keyPassword = localOrEnv("guardian.keystore.keyPassword", "KEY_PASSWORD")
    }
  }

  buildTypes {
    release {
      isCrunchPngs = false
      isMinifyEnabled = true
      isShrinkResources = true
      buildConfigField("String", "BACKEND_BASE_URL", "\"$releaseBackendUrl\"")
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      signingConfig = signingConfigs.getByName("release")
    }
    debug {
      buildConfigField("String", "BACKEND_BASE_URL", "\"$debugBackendUrl\"")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  testOptions { unitTests { isIncludeAndroidResources = true } }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
}

googleServices { missingGoogleServicesStrategy = MissingGoogleServicesStrategy.WARN }

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.firebase.bom))
  implementation(libs.firebase.messaging)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.biometric)
  implementation(libs.androidx.fragment.ktx)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.compose.material.icons.extended)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.core.splashscreen)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.androidx.navigation.compose)
  implementation(libs.androidx.room.ktx)
  implementation(libs.androidx.room.runtime)
  implementation(libs.androidx.work.runtime.ktx)
  implementation(libs.coil.compose)
  implementation(libs.converter.moshi)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  implementation(libs.logging.interceptor)
  implementation(libs.okhttp)
  implementation(libs.osmdroid.android)
  implementation(libs.retrofit)
  implementation(libs.zxing.core)
  "ksp"(libs.moshi.kotlin.codegen)
  testImplementation(libs.junit)
  testImplementation(libs.kotlinx.coroutines.test)
  testImplementation(libs.robolectric)
  testImplementation(libs.androidx.core)
  testImplementation(libs.androidx.junit)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
  debugImplementation(libs.androidx.compose.ui.tooling)
}
