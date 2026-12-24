# VYRA NextPlayer — بستهٔ اصلاحی نسخهٔ 1.2.3

این بسته، نسخهٔ 1.2.2 را با سه اصلاح هماهنگ به‌روزرسانی می‌کند: پخش یکپارچهٔ Native برای ویدئوهای گوشی و هارد، تشخیص قطعی‌تر حذف پوشه/فایل‌های خروجی گوشی، و بازیابی عکس شخصیت از هارد پس از اتصال مجدد.

## تغییرات نسخهٔ 1.2.3

- در Android تمام ویدئوها، چه روی گوشی و چه روی هارد، از `NativeVideoPlayerActivity` و موتورهای Media3/LibVLC پخش می‌شوند.
- ویدئوی محلی با URI نوع `content://` مستقیماً به پلیر Native داده می‌شود؛ برای پخش محلی Blob یا WebView استفاده نمی‌شود.
- پلیر قدیمی HTML در Android راه‌اندازی نمی‌شود و در صورت خطای Native نیز fallback به آن وجود ندارد. کد مرورگری فقط برای اجرای غیر Android حفظ شده است.
- صف پخش می‌تواند ترکیبی از ویدئوهای محلی و HDD باشد؛ صف صرفاً محلی به اتصال هارد وابسته نیست. در Android کنترل‌ها و راه‌اندازی پلیر HTML قدیمی هم غیرفعال‌اند.
- حذف واقعی ویدئو یا پوشه‌های والد در خروجی گوشی توسط بررسی زنجیرهٔ پوشه‌های SAF تشخیص داده می‌شود. در نتیجه Snapshot محلیِ بدون ویدئوی معتبر از برنامه حذف می‌شود.
- خطای موقت DocumentsProvider باعث حذف اشتباه رجیستری نمی‌شود.
- اگر عکس خروجی گوشی حذف شود، مسیر عکس اصلی HDD حفظ می‌شود و پس از اتصال مجدد هارد، عکس شخصیت دوباره بارگذاری می‌شود؛ بازذخیرهٔ ویدئو نیز این مرجع پشتیبان را پاک نمی‌کند.
- نسخهٔ برنامه و lockfile به `1.2.3` هماهنگ شده‌اند.

## ساختار مخزن GitHub

محتویات ZIP را در ریشهٔ مخزن GitHub استخراج کن. ساختار اصلی:

```text
repository-root/
├── .github/
│   └── workflows/
│       └── android-build.yml
├── Archive-Android-Source/
│   ├── www/
│   ├── src/
│   ├── android-native/
│   ├── scripts/
│   ├── tests/
│   ├── package.json
│   └── package-lock.json
├── VYRA-v1.2.3-CHANGELOG_FA.md
└── BUILD-FIX-4-REPORT_FA.md
```

فایل Workflow در مسیر `.github/workflows/android-build.yml` است. این Workflow در GitHub Actions، Node.js 22، JDK 21 و Android SDK را آماده می‌کند و سپس در `Archive-Android-Source` دستورهای `npm ci` و `npm run build:android` را اجرا می‌کند.

## اجرای ساخت دستی

از ریشهٔ مخزن:

```bash
gh workflow run android-build.yml --ref "$(git branch --show-current)"
gh run watch
```

Artifact با نام `VYRA-debug-APK` منتشر می‌شود و شامل APK و فایل SHA-256 است.

## اعتبارسنجی محلی سورس نسخهٔ 1.2.3

- `node scripts/verify-source.mjs`: موفق.
- `node --check www/js/archive-app.js`: موفق.
- `node --check tests/source-smoke.test.mjs`: موفق.
- `npm run test:source`: 55 از 55 تست موفق.
- `www/native-drive-adapter.js` خروجی تولیدی است؛ اسکریپت Build پیش از تست‌ها آن را از `src/native-drive-bridge.js` دوباره تولید می‌کند. فایل تولیدی را دستی ویرایش نکن.
- کامپایل کامل Gradle و نصب روی گوشی در این محیط انجام نشده است؛ تأیید APK به اجرای موفق GitHub Actions و تست روی دستگاه نیاز دارد.

گزارش فنی در `BUILD-FIX-4-REPORT_FA.md` و جزئیات تغییرات در `Archive-Android-Source/PATCH_NOTES_FA.md` قرار دارد.

**حفظ آرشیو:** Manifest و فایل‌های اصلی روی هارد به‌عنوان منبع اصلی حفظ می‌شوند. رجیستری نسخه‌های گوشی صرفاً منبع محلی مکمل است و حذف فایل محلی، رکورد اصلی هارد را پاک نمی‌کند.
