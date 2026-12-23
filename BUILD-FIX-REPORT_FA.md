# گزارش بررسی و اصلاح خطای Build در VYRA

تاریخ بررسی: ۲۳ دسامبر ۲۰۲۶

## نتیجه اصلی

خطای گزارش‌شده در مرحلهٔ Workflow با عنوان `Build APK from a clean source checkout`، در واقع قبل از شروع Gradle اتفاق افتاده است. اسکریپت `scripts/build-android.mjs` در مرحلهٔ `[3/8] Running source smoke tests` متوقف شده و به مرحلهٔ `[4/8] Creating the Android project` یا مرحلهٔ `[8/8] Building the debug APK` نرسیده است.

تست شمارهٔ ۲۰ در `tests/source-smoke.test.mjs` عبارت دقیق `/s=1048576/` را در فایل تولیدی `www/native-drive-adapter.js` جست‌وجو می‌کرد. این تست، نام متغیر و شکل ثابت عددی خروجی minifyشدهٔ esbuild را به‌عنوان قرارداد در نظر گرفته بود. در خروجی‌ای که در لاگ دیده می‌شود، اندازهٔ همان قطعه به شکل `s=1024*1024` تولید شده است. سورس اصلی نیز `const partSize = 1024 * 1024` را تعریف می‌کند. بنابراین خطا از تغییر شکل خروجی تولیدی و تست شکننده بوده است، نه از ناهماهنگی اندازهٔ قطعه در منطق سورس.

## شواهد مستقیم از لاگ

- تست‌های ۱ تا ۱۹ موفق‌اند.
- تست ۲۰ با `ERR_ASSERTION` و پیام `The input did not match the regular expression /s=1048576/` شکست خورده است.
- تست‌های ۲۱ تا ۲۳ نیز بعد از آن اجرا و موفق شده‌اند.
- مجموع گزارش‌شده `22 pass, 1 fail` است.
- بعد از شکست تست، `build-android.mjs` با کد خروجی ۱ متوقف شده است.
- هیچ خروجی Gradle یا پیام کامپایل Java در این لاگ وجود ندارد؛ بنابراین این لاگ اثبات‌کنندهٔ خطای Gradle/Java نیست.

## اصلاحات انجام‌شده

### ۱. پایدارسازی تست Bridge

تست اکنون اندازهٔ قطعهٔ ۱ MiB را در سورس خوانا (`src/native-drive-bridge.js`) کنترل می‌کند و Bundle فشرده‌شده را فقط از نظر متدهای عمومی لازم (`pickVideoFiles`، `copyContentUriToDrive` و `addImportProgressListener`) بررسی می‌کند. نام متغیرهای داخلی، folding ثابت‌ها و whitespace خروجی esbuild دیگر بخشی از قرارداد تست نیستند.

### ۲. یکسان‌سازی ترتیب Clean Build

ترتیب اصلی ساخت در `build-android.mjs` حفظ و اکنون به‌عنوان مسیر یگانه اجرا می‌شود:

1. بررسی نحو سورس و شناسهٔ برنامه.
2. تولید مجدد Bridge از روی سورس اصلی.
3. اجرای تست‌ها روی سورس و Bundle تازه‌تولیدشده.
4. ایجاد پروژهٔ Android توسط Capacitor، فقط در صورت نبود پوشهٔ تولیدی.
5. نصب مجدد کدهای Native مرجع و وابستگی‌های پخش.
6. اجرای Capacitor Sync.
7. اعمال مجدد Native overlay مرجع.
8. اجرای `assembleDebug` و کپی APK به `release/VYRA-debug.apk`.

### ۳. حذف تست تکراری و متناقض

Workflow، `build-android.sh` و `build-android.bat` دیگر قبل از اجرای orchestrator، مجموعه تست را جداگانه روی Bundle احتمالاً قدیمی اجرا نمی‌کنند. این کار تست تکراری را حذف و مسیر CI و ساخت محلی را هماهنگ می‌کند. خود `build:android` همچنان بررسی، تولید Bridge و تست را انجام می‌دهد.

### ۴. بهبود تشخیص خطای Gradle

Gradle اکنون با `--stacktrace` اجرا می‌شود. Workflow نیز `gradle/actions/setup-gradle@v6` را برای مدیریت و cache وابستگی‌های Gradle راه‌اندازی می‌کند.

## بازبینی وابستگی‌ها

- Capacitor 8 به Node.js نسخهٔ ۲۲ یا بالاتر نیاز دارد؛ Workflow از Node 22 استفاده می‌کند. مستندات رسمی Capacitor 8 این حداقل را اعلام می‌کنند: https://capacitorjs.com/docs/v8/getting-started/environment-setup
- نسخهٔ قفل‌شدهٔ بسته‌های Capacitor در `package-lock.json`، نسخهٔ 8.7.1 است؛ این نسخه در شاخهٔ 8 همچنان منتشرشده/قابل استفاده است.
- Android Platform 36 با مستندات محیط Capacitor 8 سازگار است؛ مستندات رسمی، API 36 را آخرین پلتفرم پایدار Android در زمان سند معرفی می‌کنند.
- Media3 1.11.2 در یادداشت‌های انتشار رسمی AndroidX در ۲۱ دسامبر ۲۰۲۶ ثبت شده است: https://developer.android.com/jetpack/androidx/releases/media3
- LibVLC 3.7.8 در Maven Central موجود است؛ تاریخ انتشار گزارش‌شده ۲۴ نوامبر ۲۰۲۶ است: https://mvnrepository.com/artifact/org.videolan.android/libvlc-all/3.7.8
- Media3 عمدتاً از Decoderهای پلتفرم Android استفاده می‌کند؛ بنابراین پشتیبانی واقعی به توانایی دستگاه وابسته است. مستندات Android این وابستگی را روشن می‌کنند: https://developer.android.com/media/media3/exoplayer/supported-formats

## آزمون‌های انجام‌شده در این بررسی

- `node scripts/verify-source.mjs`: موفق.
- `node --test tests/source-smoke.test.mjs`: ۲۴ از ۲۴ موفق.
- `node --check scripts/build-android.mjs`: موفق.
- `bash -n build-android.sh`: موفق.
- کنترل ساختار ZIP نهایی: انجام می‌شود پیش از تحویل.

## محدودیت اعتبارسنجی

در محیط فعلی نصب کامل NPM با `npm ci` در مهلت اجرا تکمیل نشد و Android SDK نیز در دسترس نبود. از این رو نتوانستم `cap add android`، دریافت وابستگی‌های Gradle یا `assembleDebug` را واقعاً اجرا کنم. این محدودیت به معنای خطای سورس نیست، اما به همان اندازه هم اجازه نمی‌دهد APK موفق را ادعا کنم. مرحلهٔ بعدی اثبات عملی، اجرای Workflow اصلاح‌شده در GitHub است. اگر پس از عبور از ۲۴ تست خطای دیگری رخ دهد، آن خطا دیگر در لاگ کامل Gradle/Android ظاهر خواهد شد و باید جداگانه بررسی شود.

## مواردی که عمداً تغییر نکردند

- شناسهٔ برنامه `com.vyra.archive`.
- ساختار پوشه‌ها و Manifest آرشیو روی هارد.
- ساختار داده‌ها و مسیر مهاجرت IndexedDB.
- نسخه‌های Media3 و LibVLC که در زمان بررسی تازه و معتبر بودند.
- منطق اصلی UI و عملیات آرشیو؛ اصلاح فعلی روی CI، تست و اسکریپت‌های ساخت محدود ماند.
