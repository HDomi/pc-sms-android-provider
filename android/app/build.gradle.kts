import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// ---- 버전: desktop/package.json 의 version 하나만 고친다 ----
// PC 앱이 폰에 깔린 versionCode 와 비교해 자동 업데이트하므로, 두 앱 버전을 한 곳에서 맞춘다.
// versionCode = major * 10000 + minor * 100 + patch  (예: 1.4.2 → 10402)
val appVersion: String = Regex("\"version\"\\s*:\\s*\"(\\d+)\\.(\\d+)\\.(\\d+)\"")
    .find(rootProject.file("../desktop/package.json").readText())
    ?.let { it.groupValues.drop(1).joinToString(".") }
    ?: throw GradleException("desktop/package.json 에서 x.y.z 형식의 version 을 찾지 못했습니다")
val appVersionCode: Int = appVersion.split(".").map { it.toInt() }.let { (ma, mi, pa) ->
    require(mi < 100 && pa < 100) { "minor · patch 는 99 이하여야 합니다 ($appVersion)" }
    ma * 10000 + mi * 100 + pa
}

// ---- 릴리즈 서명 키 ----
// 1) 환경 변수 (GitHub Actions): SMS_BRIDGE_KEYSTORE_FILE / _PASSWORD, SMS_BRIDGE_KEY_ALIAS / _PASSWORD
// 2) android/keystore.properties (로컬, 커밋 금지): storeFile / storePassword / keyAlias / keyPassword
// 둘 다 없으면 디버그 키로 서명한다. 단 SMS_BRIDGE_REQUIRE_SIGNING=1 이면(릴리즈 워크플로) 빌드를 실패시킨다.
// 키가 바뀌면 폰에서 "install -r" 이 서명 불일치로 실패하므로, 배포를 시작하면 같은 키를 계속 써야 한다.
data class ReleaseKey(val file: File, val storePassword: String, val alias: String, val keyPassword: String)

val releaseKey: ReleaseKey? = run {
    val env = System.getenv()
    env["SMS_BRIDGE_KEYSTORE_FILE"]?.takeIf { it.isNotBlank() }?.let { path ->
        return@run ReleaseKey(
            file = file(path).takeIf { it.isAbsolute } ?: rootProject.file(path),
            storePassword = env["SMS_BRIDGE_KEYSTORE_PASSWORD"].orEmpty(),
            alias = env["SMS_BRIDGE_KEY_ALIAS"].orEmpty(),
            keyPassword = env["SMS_BRIDGE_KEY_PASSWORD"] ?: env["SMS_BRIDGE_KEYSTORE_PASSWORD"].orEmpty(),
        )
    }
    val propsFile = rootProject.file("keystore.properties")
    if (!propsFile.exists()) return@run null
    val p = Properties().apply { propsFile.inputStream().use { load(it) } }
    ReleaseKey(
        file = rootProject.file(p.getProperty("storeFile") ?: throw GradleException("keystore.properties 에 storeFile 이 없습니다")),
        storePassword = p.getProperty("storePassword").orEmpty(),
        alias = p.getProperty("keyAlias").orEmpty(),
        keyPassword = p.getProperty("keyPassword") ?: p.getProperty("storePassword").orEmpty(),
    )
}?.also { k ->
    if (!k.file.exists()) throw GradleException("서명 키 파일이 없습니다: ${k.file}")
    if (k.alias.isBlank() || k.storePassword.isBlank()) throw GradleException("서명 키의 alias 또는 비밀번호가 비어 있습니다")
}

if (releaseKey == null && System.getenv("SMS_BRIDGE_REQUIRE_SIGNING") == "1") {
    throw GradleException("릴리즈 서명 키가 없습니다. GitHub Secrets(ANDROID_KEYSTORE_BASE64 등) 또는 android/keystore.properties 를 확인하세요")
}

android {
    namespace = "com.smsbridge.provider"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.smsbridge.provider"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
    }

    signingConfigs {
        if (releaseKey != null) {
            create("release") {
                storeFile = releaseKey.file
                storePassword = releaseKey.storePassword
                keyAlias = releaseKey.alias
                keyPassword = releaseKey.keyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (releaseKey != null) "release" else "debug")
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
    lint {
        // 이 앱은 Play 스토어에 올리지 않는다 (SEND_SMS 정책). 해당 경고로 빌드를 막지 않는다.
        disable += setOf("ProtectedPermissions", "ExpiredTargetSdkVersion")
        abortOnError = false
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
}
