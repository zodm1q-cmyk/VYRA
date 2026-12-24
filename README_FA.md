# VYRA — بستهٔ اصلاحی نسخهٔ 1.2.2 (مبتنی بر 1.2.1)

این بسته، نسخهٔ قبلی `VYRA-NextPlayer-v1.2.0-SaveToPhone` را به‌روزرسانی می‌کند و قابلیت ذخیره در گوشی را به یک آرشیو محلی مستقل و قابل استفاده بدون هارد تبدیل می‌کند.

## تغییرات اصلی نسخهٔ 1.2.1

- شخصیت دارای حداقل یک ویدئوی ذخیره‌شده روی گوشی، حتی بدون اتصال هارد در صفحهٔ اصلی نمایش داده می‌شود.
- نام و Snapshot اطلاعات شخصیت از رجیستری Native گوشی بازیابی می‌شود.
- عکس پروفایل ذخیره‌شده از URI پایدار SAF و استریم Native نمایش داده می‌شود؛ نیازی به بارگذاری کامل تصویر به Blob یا Base64 نیست.
- ویدئوهای محلی و فهرست هارد بر اساس شناسهٔ ویدئو ادغام می‌شوند؛ نسخهٔ ذخیره‌شده فقط یک کارت می‌سازد و اولویت پخش با گوشی است.
- هنگام اتصال هارد، سایر ویدئوهای همان شخصیت از Manifest هارد اضافه می‌شوند.
- حذف نسخهٔ گوشی باعث حذف رکورد اصلی هارد نمی‌شود؛ پس از تشخیص قطعی نبود فایل محلی، نسخهٔ هارد دوباره قابل نمایش و پخش است.
- خطاهای موقت SAF/ DocumentsProvider و حتی خطای موقت خواندن Manifest در مسیر مرور نباید کل گالری را متوقف کنند. داده‌های محلی حفظ و نمایش داده می‌شوند؛ هنگام خطای بازکردن نسخهٔ محلی، در صورت دسترسی به هارد، پخش همان دفعه به نسخهٔ اصلی هارد برمی‌گردد. مسیرهای نوشتن Manifest همچنان fail-fast هستند.

## قرار دادن در مخزن GitHub

محتویات این بسته را در ریشهٔ مخزن GitHub استخراج کن. ساختار مهم باید دقیقاً این‌گونه باشد:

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
├── VYRA_PROJECT_AUDIT_FA.md
└── README_FA.md
```

فایل Workflow در مسیر ریشهٔ `.github/workflows/android-build.yml` قرار دارد و با Push یا اجرای دستی `workflow_dispatch` اجرا می‌شود. در GitHub Actions، Node.js 22، JDK 21 و Android SDK نصب می‌شوند؛ سپس `npm ci` و `npm run build:android` در پوشهٔ `Archive-Android-Source` اجرا می‌شوند.

## اجرای ساخت

بعد از استخراج و ثبت تغییرات در مخزن، اجرای دستی از ریشهٔ مخزن:

```bash
gh workflow run android-build.yml --ref "$(git branch --show-current)"
```

مشاهدهٔ آخرین اجرا:

```bash
gh run watch
```

Artifact خروجی با نام `VYRA-debug-APK` منتشر می‌شود و شامل `VYRA-debug.apk` و `SHA256SUMS.txt` است.

## اعتبارسنجی نسخهٔ 1.2.1

- `node scripts/verify-source.mjs`: موفق.
- `node --test tests/source-smoke.test.mjs`: ۴۷ از ۴۷ تست موفق.
- بررسی نحو `archive-app.js` و `native-drive-bridge.js`: موفق.
- فایل `www/native-drive-adapter.js` خروجی تولیدی است؛ Workflow پیش از `cap sync` آن را از `src/native-drive-bridge.js` دوباره تولید می‌کند. سورس مرجع را فقط در `src/` تغییر بده.
- ساخت واقعی APK و تست روی گوشی فیزیکی در این محیط انجام نشده است. موفقیت نهایی باید در GitHub Actions و سپس با سناریوی آفلاین/اتصال هارد روی دستگاه تأیید شود.

جزئیات فنی در `Archive-Android-Source/PATCH_NOTES_FA.md` و گزارش مبنا به‌علاوهٔ الحاقیهٔ نسخهٔ 1.2.1 در `VYRA_PROJECT_AUDIT_FA.md` آمده‌اند.

**حفظ آرشیو:** نسخهٔ جدید Manifest هارد و فایل‌های اصلی روی هارد را تغییر نمی‌دهد. رجیستری نسخه‌های گوشی در SharedPreferences اندروید باقی می‌ماند.


## اصلاح Build در نسخهٔ 1.2.2

در اجرای GitHub Actions نسخهٔ 1.2.1، تست‌های سورس موفق بودند اما کامپایلر Java در `ExternalDrivePlugin.java` و متد `listLocalVideoCopies` به‌دلیل checked exception بودن `org.json.JSONException` روی فراخوانی‌های `JSONObject.put` متوقف شد. در نسخهٔ 1.2.2، کل تراکنش بازبینی در `try/catch (JSONException)` قرار گرفته است؛ در صورت شکست، رجیستری پایدار قبلی بازگردانده می‌شود و هیچ رجیستری ناقصی روی حافظه نوشته نمی‌شود. تست بازگشتی اختصاصی نیز اضافه شده است.

این رخداد خطای کش Gradle نبود. وظایف `FROM-CACHE` در لاگ موفق بودند و شکست دقیقاً در `:app:compileDebugJavaWithJavac` رخ داد؛ به همین دلیل کش Gradle حفظ شده و علت سورس اصلاح شده است.


گزارش کامل خطای کامپایل و اصلاح نسخهٔ 1.2.2 در `BUILD-FIX-3-REPORT_FA.md` قرار دارد.
