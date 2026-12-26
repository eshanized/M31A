---
title: बिल्ड सिस्टम
description: M31A कैसे वर्कस्पेस कंपाइल करता है, CLI बंडल करता है, सैंडबॉक्स इमेज बनाता है, और रिलीज आर्टिफैक्ट्स उत्पन्न करता है।
---

M31A सादे Node स्क्रिप्ट्स, TypeScript प्रोजेक्ट रेफरेंसेस, और esbuild के साथ बिल्ड होता है। कोई अलग मोनोरिपो बिल्ड टूल नहीं है: `npm run build` `scripts/build.js` चलाता है, जो प्रत्येक npm वर्कस्पेस को कंपाइल करता है।

## बिल्ड कमांड्स

| कमांड | प्रभाव |
| --- | --- |
| `npm run build` | `scripts/build.js` के माध्यम से सभी वर्कस्पेस कंपाइल करें। |
| `npm run build:packages` | प्रत्येक वर्कस्पेस के बिल्ड स्क्रिप्ट चलाएं। |
| `npm run bundle` | कमिट इन्फो जनरेट करें, ब्राउज़र MCP एसेट्स बनाएं, `esbuild.config.js` चलाएं, बंडल एसेट्स कॉपी करें। |
| `npm run build:all` | `npm run build` प्लस सैंडबॉक्स इमेज। |
| `npm run build:sandbox` | `scripts/build_sandbox.js` के माध्यम से कंटेनर सैंडबॉक्स बनाएं। |
| `npm run build:binary` | `scripts/build_binary.js` के माध्यम से SEA बाइनरी उत्पन्न करें। |
| `npm run generate` | बिल्ड द्वारा उपयोग की जाने वाली Git कमिट इन्फो जनरेट करें। |
| `npm run transparency:generate` | डिपेंडेंसी इन्वेंट्री, CycloneDX 1.6 SBOM, और `THIRD_PARTY_NOTICES.md` जनरेट करें। |
| `npm run transparency:validate` | वेंडर्ड JSON स्कीमा के विरुद्ध CycloneDX 1.6 SBOM वैलिडेट करें। |
| `npm run transparency:verify-package` | ट्रांसपेरेंसी आर्टिफैक्ट्स और मैनिफेस्ट सटीकता के लिए पैक्ड npm टारबॉल जांचें। |
| `npm run clean` | `scripts/clean.js` के साथ जनरेटेड आर्टिफैक्ट्स हटाएं। |
| `npm run preflight` | क्लीन, इंस्टॉल, फॉर्मेट, बिल्ड, लिंट, टाइपचेक, और टेस्ट। |

## TypeScript कॉन्फिगरेशन

रूट `tsconfig.json` स्ट्रिक्ट है, `NodeNext` मॉड्यूल रिज़ॉल्यूशन का उपयोग करता है, मॉडर्न ECMAScript को टार्गेट करता है, और `react-jsx` ट्रांसफॉर्म के साथ कम्पोजिट प्रोजेक्ट रेफरेंसेस को सक्षम करता है। प्रत्येक वर्कस्पेस का अपना `tsconfig.json` होता है; इम्पोर्ट्स को पैकेज बाउंड्रीज के भीतर रहना चाहिए (ESLint द्वारा लागू)।

## बंडलिंग

`esbuild.config.js` `packages/cli/index.ts` को `bundle/m31a.js` में बंडल करता है, npm पैकेज का `bin` टार्गेट, `splitting: true` और ESM आउटपुट के साथ। यह `bundle/worker/worker-entry.js` पर Ink वर्कर एंट्री पॉइंट भी बनाता है और WASM लोडर को एम्बेड करता है। `@lydell/node-pty` और `@github/keytar` जैसे नेटिव मॉड्यूल एक्सटर्नल हैं।

`scripts/copy_bundle_assets.js` Seatbelt `.sb` प्रोफाइल्स, कोर पॉलिसी TOMLs को `bundle/policies/` में, बंडल्ड ब्राउज़र MCP एसेट्स, बिल्ट-इन स्किल्स को `bundle/builtin/` में, और किसी भी रूट `docs/` डायरेक्टरी को कॉपी करता है। `scripts/build_package.js` रूट docs को `packages/core/dist/docs/` में भी कॉपी करता है जब मौजूद हों।

`npm run bundle` पहले `npm run generate` चलाता है, `@m31a/genai`, `@m31a/core`, और `@m31a/devtools` बनाता है, और esbuild को इनवोक करने से पहले कोर के लिए ब्राउज़र MCP एसेट्स बनाता है।

## सैंडबॉक्स इमेज

`npm run build:sandbox` रूट `Dockerfile` से `ghcr.io/eshanized/m31a-sandbox:2.7.0` बनाता है। कंटेनर सैंडबॉक्स वर्कफ्लो [सैंडबॉक्सिंग](/hi/guides/sandboxing) में दस्तावेज़ है।

## सिंगल-एक्सीक्यूटेबल एप्लिकेशन्स

`npm run build:binary` `dist/` क्लीन करता है, CLI को पुनः बंडल करता है, होस्ट ripgrep बाइनरी को `bundle/vendor/ripgrep/` में कॉपी करता है, नेटिव मॉड्यूल्स को `bundle/native_modules/` में स्टेज और साइन करता है, और हर एम्बेडेड फाइल के SHA-256 हैश के साथ `bundle/manifest.json` लिखता है। फिर यह `dist/<platform>-<arch>/m31a` उत्पन्न करता है (Windows पर `m31a.exe`)।

Node 25.5 और नए पर यह नेटिव `node --build-sea` उपयोग करता है; पुराने वर्जन `--experimental-sea-config` और `postject` का उपयोग करते हैं मानक SEA सेंटिनल के साथ। macOS बाइनरी `APPLE_IDENTITY` के साथ कोडसाइन्ड होती हैं, Windows बाइनरी `signtool` उपयोग करती हैं, और Linux बाइनरी अनसाइन्ड होती हैं। `SKIP_SIGNING=true` साइनिंग को बायपास करता है।

लॉन्चर `sea/sea-launch.cjs` एसेट्स को प्रति-यूजर रनटाइम डायरेक्टरी में निकालता है, प्रत्येक हैश वेरिफाई करता है, और `m31a.mjs` लॉन्च करता है।

रिलीज वर्कफ्लो इनके लिए बाइनरी बनाता है:

- `linux-x64`
- `linux-arm64`
- `darwin-arm64` (डिफ़ॉल्ट `macos-26`, `MACOS_ARM64_RUNNER` से ओवरराइड योग्य; बिल्ड और पैकेजिंग एक ही समेकित रनर पर चलते हैं)
- `darwin-x64` (`macos-15-intel`)
- `win32-x64` (स्टैंडअलोन `.exe`, ZIP, स्थिर MSI इंस्टॉलर और Chocolatey पैकेज)

`sea/sea-launch.cjs` लॉन्चर बूटस्ट्रैप है; `sea/sea-launch.test.js` इसे वेरिफाई करता है। प्रत्येक रिलीज के साथ `SHA256SUMS` पब्लिश होता है।

## जनरेटेड फाइलें

| पथ | जनरेटर |
| --- | --- |
| `packages/cli/src/generated/` | बिल्ड-टाइम कमिट इन्फो। |
| `packages/core/src/generated/` | बिल्ड-टाइम जनरेटेड सोर्स। |
| `packages/devtools/src/_client-assets.ts` | एम्बेडेड क्लाइंट एसेट्स। |
| `schemas/settings.schema.json` | `npm run schema:settings`। |

जनरेटेड पाथ्स git द्वारा नज़रअंदाज किए जाते हैं और `npm run clean` द्वारा हटा दिए जाते हैं।

## डिपेंडेंसी ट्रांसपेरेंसी और SBOM पाइपलाइन

`npm run bundle` के बाद सप्लाई-चेन आर्टिफैक्ट्स जनरेट और सत्यापित करने के लिए ट्रांसपेरेंसी स्क्रिप्ट्स चलाएं (आउटपुट डायरेक्टरी डिफ़ॉल्ट `dist/transparency`, या `M31A_TRANSPARENCY_OUT_DIR`):

```bash
npm run transparency:generate
npm run transparency:validate
npm run transparency:verify-package
```

`scripts/generate-dependency-transparency.js` esbuild मेटाडेटा (`bundle/esbuild-cli.meta.json`, `bundle/esbuild-worker.meta.json`, और `bundle/esbuild-externals.json`) पढ़कर `dependency-inventory.json`, `sbom/cyclonedx.json` (CycloneDX 1.6), और `THIRD_PARTY_NOTICES.md` लिखता है। `scripts/validate-sbom.js` `schemas/cyclonedx/` के वेंडर्ड स्कीमा के विरुद्ध SBOM जांचता है, और `scripts/verify-npm-package.js` पैक्ड npm टारबॉल सत्यापित करता है।

## क्वालिटी गेट्स

- `npm run lint:ci` रिपॉजिटरी लिंट ड्राइवर (`scripts/lint.js`) चलाता है।
- `node scripts/lint.js --check-github-actions-pinning` वर्कफ्लो एक्शन्स के लिए 40-कैरेक्टर SHAs लागू करता है।
- `npm run typecheck` सभी वर्कस्पेस और टेस्ट प्रोजेक्ट्स चेक करता है।
- `npm run test:ci` वर्कस्पेस टेस्ट्स, स्क्रिप्ट टेस्ट्स, और SEA लॉन्च टेस्ट्स चलाता है।

पूर्ण टेस्ट मैट्रिक्स के लिए [टेस्टिंग](/hi/contributing/testing) देखें।

## अगले चरण

रनटाइम व्यू के लिए [आर्किटेक्चर](/hi/reference/architecture) और पब्लिश्ड आर्टिफैक्ट्स के लिए [रिलीज](/hi/reference/releases) देखें।