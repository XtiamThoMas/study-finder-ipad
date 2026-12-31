#!/bin/bash
# build.sh <iphoneos|iphonesimulator> <www folder> <new output folder>   Needs a Mac with Xcode. Makes an unsigned app.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); sdk=$1 www=$2 out=$3 min=17.5
app=$out/Payload/StudyFinder.app; mkdir -p "$app/www"
if [ "$sdk" = iphoneos ]; then target=arm64-apple-ios$min flags=(-O) src=("$here/App.swift") plat=iPhoneOS extra=
else target=arm64-apple-ios$min-simulator flags=(-D TEST) src=("$here/App.swift" "$here/Check.swift") plat=iPhoneSimulator extra='<key>UIRequiresFullScreen</key><true/>'; fi  # lets the checks turn the iPad
xcrun -sdk "$sdk" swiftc -swift-version 5 -parse-as-library -target $target "${flags[@]}" "${src[@]}" -o "$app/StudyFinder"
for f in index.html app.mjs engine.mjs ink.mjs ipad.mjs ipad.css icon-180.png icon-512.png manifest.webmanifest pdfjs; do cp -R "$www/$f" "$app/www/"; done
sips -z 152 152 "$www/icon-512.png" --out "$app/Icon76@2x~ipad.png" >/dev/null
sips -z 167 167 "$www/icon-512.png" --out "$app/Icon83.5@2x~ipad.png" >/dev/null
version=$(xcrun -sdk "$sdk" --show-sdk-version)
cat > "$app/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.studyfinder.ipad</string><key>CFBundleName</key><string>Study Finder</string><key>CFBundleDisplayName</key><string>Study Finder</string>
<key>CFBundleExecutable</key><string>StudyFinder</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleShortVersionString</key><string>1.0</string><key>CFBundleVersion</key><string>${BUILD:-1}</string><key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleSupportedPlatforms</key><array><string>$plat</string></array><key>DTPlatformName</key><string>$sdk</string><key>DTSDKName</key><string>$sdk$version</string><key>DTPlatformVersion</key><string>$version</string>
<key>MinimumOSVersion</key><string>$min</string><key>UIDeviceFamily</key><array><integer>2</integer></array><key>LSRequiresIPhoneOS</key><true/>
<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array><key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
<key>UISupportedInterfaceOrientations</key><array><string>UIInterfaceOrientationPortrait</string><string>UIInterfaceOrientationPortraitUpsideDown</string><string>UIInterfaceOrientationLandscapeLeft</string><string>UIInterfaceOrientationLandscapeRight</string></array>
<key>CFBundleIcons~ipad</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>Icon76</string><string>Icon83.5</string></array></dict></dict>
$extra<key>UIFileSharingEnabled</key><true/><key>LSSupportsOpeningDocumentsInPlace</key><true/><key>ITSAppUsesNonExemptEncryption</key><false/>
</dict></plist>
P
plutil -convert binary1 "$app/Info.plist"
