# Building & Installing the Native Android App (APK)

This repository includes a complete **Capacitor 8 native Android project** inside the `android/` directory (`com.hoopvision.tracker`), pre-configured with:
- Camera & video media permissions (`CAMERA`, `READ_MEDIA_VIDEO`, `READ_EXTERNAL_STORAGE`)
- Native CSV file export via Android's share sheet (`@capacitor/filesystem` + `@capacitor/share`)
- HoopVision CV launcher icons (`ic_launcher`, `ic_launcher_round`, adaptive foreground) and dark slate splash screens

---

## Option A: Install Over USB with Android Studio or ADB (Local Machine)

### Prerequisites
- **Node.js 22+**
- **Java 21 (JDK 21)**
- **Android Studio** (or Android SDK + `platform-tools` for `adb`)

### Build & Install Steps
1. Enable **Developer Options** and **USB Debugging** on your Android device and connect it via USB.
2. Sync the latest web build into the native Android project:
   ```bash
   npm install
   npm run android:sync
   ```
3. Build & install the APK:
   - **Android Studio (GUI):**
     ```bash
     npm run android:open
     ```
     Select your connected Android phone in Android Studio and click **Run ▶**.
   - **Command Line (`adb` over USB):**
     ```bash
     cd android
     ./gradlew assembleDebug
     adb install -r app/build/outputs/apk/debug/app-debug.apk
     ```

---

## Option B: Download a Ready-to-Install `.apk` via GitHub Actions (No Android Studio Needed)

This project includes `.github/workflows/android-apk.yml`. When pushed to GitHub (`main` branch or manually triggered from **Actions → Build Android APK**), GitHub compiles the Android Gradle project and uploads **`HoopVision-CV-debug-apk`** (`app-debug.apk`), which you can download and install on your Android phone.
