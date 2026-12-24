# گزارش اصلاحات VYRA v1.2.3

تاریخ: ۲۴ دسامبر ۲۰۲۶
نسخهٔ مبنا: VYRA NextPlayer v1.2.2 Java Compile Fix
نسخهٔ خروجی: VYRA NextPlayer v1.2.3 Native Local Player Fix

## یافته‌های بررسی

### پخش محلی با پلیر اشتباه
در کد نسخهٔ مبنا، `openPlayer` برای ویدئوی محلی مسیر WebView و HTML player را طی می‌کرد، در حالی که ویدئوی HDD از `openNativeVideoPlayer` استفاده می‌کرد. در v1.2.3 هر دو منبع در Android از همان Activity Native استفاده می‌کنند. URI محلی مستقیماً به شکل `content://` عبور می‌کند. مسیر HTML در Android fail-closed است و راه‌اندازی UI/listenerهای آن نیز انجام نمی‌شود؛ حالت browser غیر Android حفظ شده است.

### ماندن رکورد پس از حذف پوشه
نسخهٔ قبلی بیشتر روی query کردن URI تمرکز داشت. بعضی DocumentsProviderها می‌توانند URI فرزند را تا مدتی قابل query نگه دارند یا اطلاعات سند را با تأخیر به‌روزرسانی کنند. اکنون عضویت هر فایل در لیست والدهای SAF هم بررسی می‌شود؛ برای نمونه، ویدئو باید زیر پوشهٔ Videos، آن پوشه زیر پوشهٔ شخصیت و پوشهٔ شخصیت زیر ریشهٔ خروجی ثبت‌شده وجود داشته باشد. نتیجهٔ فهرست هر والد در طول یک reconciliation cache می‌شود. حذف قطعی، نگاشت را prune می‌کند؛ خطای دسترسی یا Provider به‌صورت uncertainty ثبت می‌شود.

### ناپدیدشدن عکس بعد از اتصال HDD
Metadata محلی اکنون مسیر عکس اصلی HDD را به‌عنوان fallback حفظ می‌کند. اگر عکس گوشی حذف شود، رجیستری محلی URI آن را پاک می‌کند اما اطلاعات عکس HDD را حفظ می‌کند. بازذخیرهٔ ویدئو نیز این مرجع پشتیبان را حفظ می‌کند. هنگام refresh اتصال، ورود به صفحهٔ شخصیت و بارگذاری تنبل کارت‌های خانه، عکس مجدداً از HDD hydrate می‌شود.

### باقی‌ماندن شخصیت پس از حذف کامل خروجی محلی
اگر آخرین ویدئوی محلی یا پوشهٔ خروجی حذف شود و رکوردی از شخصیت در Manifest هارد موجود نباشد، صفحهٔ جزئیات قدیمی دیگر باقی نمی‌ماند؛ برنامه کش را بی‌اعتبار می‌کند و به فهرست تازه‌شده برمی‌گردد. اگر هارد متصل باشد، Manifest پیش از حذف صفحه دوباره خوانده می‌شود تا خطای موقت خواندن Manifest با حذف واقعی شخصیت اشتباه نشود.

## فایل‌های اصلی تغییرکرده
- `www/js/archive-app.js`: یکپارچه‌سازی مسیر پخش Native، mixed playlist، مسیر fallback تصویر HDD، refresh هنگام resume/reconnect، و جلوگیری از setup پلیر وب در Android.
- `android-native/ExternalDrivePlugin.java`: پشتیبانی URIهای محلی در صف Native، resolve تنبل درخت HDD، preflight اسناد و بررسی زنجیرهٔ پوشه‌ها برای ویدئو و عکس.
- `tests/source-smoke.test.mjs`: تست‌های رگرسیون برای مسیرهای جدید و عدم راه‌اندازی پلیر HTML در Android.
- `package.json` و `package-lock.json`: ارتقا و هماهنگ‌سازی نسخه به 1.2.3.

## اعتبارسنجی
- `node scripts/verify-source.mjs`: موفق.
- `node --check www/js/archive-app.js`: موفق.
- `node --check tests/source-smoke.test.mjs`: موفق.
- `npm run test:source`: 55 از 55 موفق.
- خروجی `www/native-drive-adapter.js` در مرحلهٔ `[2/8]` اسکریپت `build-android.mjs` با `npm run build:bridge` دوباره تولید می‌شود؛ سورس معتبر Bridge در `src/native-drive-bridge.js` است.

## محدودیت Build
در محیط فعلی `node_modules/.bin/esbuild` موجود نبود و تلاش برای نصب وابستگی‌ها به timeout شبکه خورد؛ Android SDK/پروژهٔ Gradle تولیدشده نیز برای اجرای Gradle Build در این محیط آماده نبود. بنابراین APK تولید یا روی گوشی نصب نشده است. Workflow گیت‌هاب ابتدا `npm ci`، سپس Build Bridge، تست‌های سورس، آماده‌سازی Capacitor و در پایان `assembleDebug` را اجرا می‌کند. سبز شدن این Workflow برای تأیید APK ضروری است.

## منابع فنی بررسی‌شده
- مستند رسمی Media3 دربارهٔ `MediaItem` و پخش URI/Playlist: https://developer.android.com/media/media3/exoplayer/media-items
- مستند رسمی Android دربارهٔ `Intent.ACTION_OPEN_DOCUMENT_TREE`، URIهای `content://` و مجوز persistable: https://developer.android.com/reference/android/content/Intent
- مستند Storage Access Framework: https://developer.android.com/guide/topics/providers/document-provider
