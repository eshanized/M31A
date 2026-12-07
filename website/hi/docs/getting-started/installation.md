---
title: इंस्टॉलेशन
description: M31A को npm, GitHub Releases, स्टैंडअलोन बाइनरी, या सोर्स से इंस्टॉल करें।
---

- **नेटिव OS इंस्टॉलर और SEA बाइनरी**: पहले से Node.js इंस्टॉल होना आवश्यक नहीं है। Linux पर `glibc >= 2.28` आवश्यक है (Debian 11+, Ubuntu 20.04+, RHEL/Rocky 9+, Arch Linux; Alpine/musl समर्थित नहीं है)।
- **npm / `npx` / सोर्स इंस्टॉल**: **Node.js `>=20.0.0`** आवश्यक है। `node --version` से अपना वर्जन जांचें; रिपॉजिटरी `.nvmrc` में Node `20` पिन करता है।

## इंस्टॉल किए बिना चलाएं

```bash
npx m31a
```

यह npm कैश में लेटेस्ट पब्लिश्ड पैकेज डाउनलोड करता है और इंटरैक्टिव टर्मिनल UI लॉन्च करता है। यदि आप ऑटोमेशन में वन-टाइम इंस्टॉल प्रॉम्प्ट को छोड़ना चाहते हैं तो `npx` इनवोकेशन में `--yes` जोड़ें।

## ग्लोबली इंस्टॉल करें

```bash
npm install -g m31a
m31a --version
```

`m31a` एक्जीक्यूटेबल बंडल्ड एंट्री पॉइंट `bundle/m31a.js` द्वारा प्रदान किया जाता है। पब्लिश्ड npm पैकेज में केवल `bundle/`, `README.md`, और `LICENSE` होता है।

## नेटिव इंस्टॉलर और GitHub Releases

[GitHub Releases](https://github.com/eshanized/M31A/releases) OS-नेटिव इंस्टॉलर, क्रॉस-प्लेटफॉर्म SEA आर्काइव और `SHA256SUMS.txt` पब्लिश करता है (Node.js प्री-इंस्टॉल की आवश्यकता नहीं):

| प्लेटफॉर्म | नेटिव इंस्टॉलर | आर्काइव |
| --- | --- | --- |
| Windows x64 | `m31a-vX.Y.Z-win32-x64.msi`, पोर्टेबल `.exe` (सत्यापित होने पर) | `m31a-vX.Y.Z-win32-x64.zip` |
| macOS Apple Silicon | `m31a-vX.Y.Z-darwin-arm64.pkg`, `m31a-vX.Y.Z-darwin-arm64.dmg` | `m31a-vX.Y.Z-darwin-arm64.tar.gz` |
| macOS Intel x64 | `m31a-vX.Y.Z-darwin-x64.pkg`, `m31a-vX.Y.Z-darwin-x64.dmg` | `m31a-vX.Y.Z-darwin-x64.tar.gz` |
| Linux x86_64 | `m31a_<ver>_amd64.deb`, `m31a-<ver>.x86_64.rpm`, `m31a-<ver>-x86_64.pkg.tar.zst` | `m31a-vX.Y.Z-linux-x64.tar.gz` |
| Linux ARM64 | `m31a_<ver>_arm64.deb`, `m31a-<ver>.aarch64.rpm` | `m31a-vX.Y.Z-linux-arm64.tar.gz` |

चेकसम सत्यापित करके अपने OS पैकेज मैनेजर से इंस्टॉल करें:

```bash
# चेकसम सत्यापन (Linux)
sha256sum -c SHA256SUMS.txt --ignore-missing

# Debian / Ubuntu
sudo apt install ./m31a_0.2.3_amd64.deb

# Fedora / RHEL / Rocky
sudo dnf install ./m31a-0.2.3.x86_64.rpm

# Arch Linux
sudo pacman -U ./m31a-0.2.3-x86_64.pkg.tar.zst
```

```powershell
# Windows (.msi इंस्टॉल और अनइंस्टॉल)
msiexec /i m31a-v0.2.3-win32-x64.msi /qn
```

## सोर्स से बिल्ड करें

इस पथ का उपयोग तब करें जब आप M31A को मॉडिफाई करना चाहते हैं या लेटेस्ट `master` कोड चलाना चाहते हैं।

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
npm run build
npm start
```

`npm run build` हर वर्कस्पेस को कंपाइल करता है। `npm start` डेवलपमेंट मोड में `scripts/start.js` चलाता है। npm पैकेज द्वारा उपयोग किए जाने वाले बंडल्ड CLI एंट्री पॉइंट को बनाने के लिए, `npm run bundle` चलाएं।

### वैकल्पिक सैंडबॉक्स इमेज

यदि आप कंटेनर-आधारित सैंडबॉक्सिंग का उपयोग करने की योजना बना रहे हैं, तो सैंडबॉक्स इमेज भी बनाएं:

```bash
npm run build:all
```

इमेज टैग `ghcr.io/eshanized/m31a-sandbox:0.2.3` है। डिफॉल्ट बिल्ड (`npm run build`) इसे रीबिल्ड नहीं करते।

## इंस्टॉलेशन वेरिफाई करें

```bash
m31a --version
m31a --help
m31a --list-models
```

`--list-models` के लिए वैध प्रमाणीकरण आवश्यक है; [प्रमाणीकरण](./authentication.md) देखें।

## शेल कम्पलीशन और अलायस

CLI yargs के साथ बनाया गया है और इसके स्टैंडर्ड ऑप्शन पार्सिंग को सपोर्ट करता है। सोर्स से चलाते समय एक सामान्य सुविधाजनक अलायस है:

```bash
alias m31a="node /path/to/M31A/packages/cli"
```

## इंस्टॉलेशन समस्या निवारण

- **`node: bad option` या सिंटैक्स एरर** — Node.js 20 या नए में अपग्रेड करें।
- **ग्लोबल इंस्टॉल के दौरान परमिशन एरर** — `sudo` के बजाय [nvm](https://github.com/nvm-sh/nvm) जैसे Node वर्जन मैनेजर का उपयोग करें।
- **मिसिंग ऑप्शनल नेटिव मॉड्यूल** — `node-pty` और `@github/keytar` ऑप्शनल डिपेंडेंसी हैं। जब वे अनुपलब्ध होते हैं तो M31A नॉन-PTY शेल एक्जीक्यूशन और फाइल स्टोरेज पर फॉलबैक करता है।
- **पहले रन पर वर्कस्पेस ट्रस्ट वार्निंग** — अपेक्षित व्यवहार। [सैंडबॉक्सिंग](../guides/sandboxing.md) देखें।

## अगले चरण

[प्रमाणीकरण](./authentication.md) के साथ जारी रखें, फिर [क्विकस्टार्ट](./quickstart.md)।