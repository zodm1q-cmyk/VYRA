# گزارش جامع بررسی پروژهٔ VYRA Android

**نسخهٔ گزارش:** ۱٫۰  
**تاریخ بررسی:** ۲۴ دسامبر ۲۰۲۶  
**فایل مبنا:** `VYRA-NextPlayer-Integration-v1-Java-Build-Fix(1).zip`  
**SHA-256 فایل مبنا:** `a92855e8a3fd89f2b4c73e26d0f7aa9ebfb9737e13a5dd65e1a13dc09e6fd659`

---

## ۱. نتیجهٔ مدیریتی

این پروژه یک برنامهٔ آرشیو رسانه با هستهٔ وب، بسته‌بندی Android از طریق Capacitor، اتصال هارد خارجی با Android Storage Access Framework (SAF)، انتقال مستقیم ویدئو در کد Native و پلیر Native مبتنی بر Media3/LibVLC است. ظاهر برنامه و بخشی از رابط پلیر با CSS، WebGL و Jetpack Compose ساخته شده‌اند و GitHub Actions مسئول تولید APK است.

**ارزیابی کلی:** معماری اصلی پروژه منطقی و در چند بخش با دقت طراحی شده است؛ به‌خصوص نگهداری اطلاعات آرشیو روی هارد، انتقال Native ویدئو بدون Base64، پخش مستقیم از Content URI و تفکیک سورس Native از پوشهٔ Android تولیدشده. بااین‌حال، این بسته هنوز مدرک کافی برای اعلام «Build نهایی موفق و APK آمادهٔ انتشار» ندارد.

### وضعیت فعلی در یک نگاه

| حوزه | نتیجه | توضیح |
|---|---|---|
| ساختار مخزن و پوشه‌ها | خوب | مرز سورس اصلی، فایل‌های تولیدی و Workflow روشن است. |
| بررسی نحوی سورس وب | موفق | `verify-source` اجرا شد و موفق بود. |
| تست‌های موجود | موفق | هر ۳۵ تست `source-smoke` پاس شدند. |
| منطق معماری ذخیره‌سازی هارد | خوب با ریسک‌های باقیمانده | Manifest و فایل‌های رسانه‌ای روی هارد جدا هستند؛ پاک‌سازی فایل‌های یتیم هنوز ابزار مستقل ندارد. |
| انتقال Native ویدئو | طراحی خوب | کپی با ContentResolver و جریان بایتی Native انجام می‌شود، نه عبور کل ویدئو از WebView. |
| پخش مستقیم از هارد | طراحی خوب، نیازمند تست دستگاه | Range فقط با طول واقعی AssetFileDescriptor فعال می‌شود؛ Media3 و LibVLC مسیرهای جایگزین دارند. |
| پلیر Compose | پیاده‌سازی گسترده | ساختار کنترل‌ها و ژست‌ها پیشرفته است، اما کامپایل نهایی و تست لمسی واقعی اثبات نشده‌اند. |
| ساخت Gradle/APK | تأیید نشده | در این محیط Android SDK و پروژهٔ Android تولیدشده وجود ندارد؛ در ZIP نیز APK موفق نهایی ارائه نشده است. |
| خروجی ZIP/دانلود و اشتراک‌گذاری | نیازمند بهبود مهم | مسیر فعلی فایل‌ها را در Blobهای کامل حافظهٔ WebView جمع می‌کند و برای آرشیو بزرگ ریسک OOM دارد. |
| آماده‌سازی انتشار | ناقص | Workflow فعلاً APK از نوع Debug می‌سازد؛ مسیر Release و امضای انتشار تعریف نشده است. |

**نتیجهٔ مهم:** پاس شدن ۳۵ تست، موفقیت تست‌های قراردادی سورس را ثابت می‌کند؛ اما کامپایل Kotlin/Java، لینک شدن کتابخانه‌های Native، تولید APK، نصب روی گوشی و عملکرد واقعی هارد/OTG را ثابت نمی‌کند. اولویت اول توسعه باید عبور از یک Clean Build واقعی در GitHub Actions باشد.

---

## ۲. دامنه و روش بررسی

آرشیو دریافتی دارای **۴۶ فایل** است. پوشهٔ اصلی `Archive-Android-Source/` در مجموع حدود **۱۷٬۴۳۸ خط** در فایل‌های متنی، کد، تنظیمات، مستندات و مجوزها دارد. بررسی با دنبال کردن جریان‌های وابسته به هم انجام شد؛ یعنی مسیر داده از انتخاب هارد تا ثبت Manifest، واردسازی، خواندن، پخش، حذف و خروجی گرفتن همراه با مسیر تولید APK بررسی شد.

اعتبارسنجی‌های اجراشده در همین نسخه:

```text
node scripts/verify-source.mjs
Source verification passed: 8 source modules, 1 inline bootstrap script(s), and modular CSS assets.

node --test tests/source-smoke.test.mjs
35 tests passed, 0 failed, 0 skipped.

unzip -t VYRA-NextPlayer-Integration-v1-Java-Build-Fix(1).zip
No errors detected in compressed data.
```

محدودیت مهم محیط بررسی: Android SDK نصب نبود، پوشهٔ `android/` تولیدشده وجود نداشت، Gradle Wrapper در بستهٔ منبع نیست و وابستگی‌های npm/Gradle برای Build کامل آماده نبودند. بنابراین این بررسی عمداً ادعای تولید APK یا اجرای برنامه روی گوشی را ندارد.

---

## ۳. معماری واقعی برنامه

```text
GitHub repository root
├── .github/workflows/android-build.yml
└── Archive-Android-Source/
    ├── www/                         رابط و منطق وب برنامه
    ├── src/native-drive-bridge.js   سورس اصلی پل JS به Native
    ├── android-native/              سورس قطعی Java/Kotlin
    ├── scripts/                     آماده‌سازی، تولید Bridge و Build
    ├── tests/                       تست‌های قراردادی سورس
    ├── third_party/                 اعلان منبع و مجوز NextPlayer
    └── package.json / package-lock.json

Build:
verify source → build bridge → 35 tests → Capacitor android add
→ prepare native layer → cap sync → re-apply native layer
→ Gradle assembleDebug → release/VYRA-debug.apk
```

### مدل ذخیره‌سازی

- فایل `Archive_Index.json` روی هارد، فهرست اصلی شخصیت‌ها، ویدئوها و مسیرهای نسبی است.
- فایل‌های واقعی عکس و ویدئو در ساختار پوشه‌ای هارد قرار دارند؛ دادهٔ حجیم رسانه‌ای نباید به IndexedDB یا حافظهٔ گوشی منتقل شود.
- IndexedDB با نام `revayat-character-studio` و نسخهٔ ۵ عمدتاً برای تنظیمات سبک و نگهداری مجوز/Handle اتصال هارد به‌کار می‌رود.
- تابع `purgeLegacyDeviceContent()` عمداً چیزی را پاک نمی‌کند؛ این تصمیم برای حفظ امکان بازیابی داده‌های نسخه‌های قدیمی درست است.
- حذف ابتدا در Manifest ثبت می‌شود و سپس حذف فیزیکی فایل‌ها تلاش می‌شود. اگر هارد جدا شود، ممکن است فایل‌های بدون ارجاع باقی بمانند، ولی Manifest نباید به فایل حذف‌شده اشاره کند.

این الگو برای آرشیو مبتنی بر هارد مناسب است؛ اما باید یک ابزار «یافتن فایل‌های یتیم و پاک‌سازی با تأیید کاربر» به آن اضافه شود.

### مسیر واردسازی و پخش

1. Android از `ACTION_OPEN_DOCUMENT` برای انتخاب ویدئو استفاده می‌کند.
2. Content URI به پلاگین Native تحویل داده می‌شود.
3. `ContentResolver` فایل را با بافرهای Native مستقیماً به هارد کپی می‌کند.
4. پس از انتقال موفق، مسیر نسبی در Manifest ثبت می‌شود.
5. برای پخش Native، URIهای SAF از روی مسیرهای نسبی حل می‌شوند و بایت ویدئو برای ساخت صف از JavaScript عبور نمی‌کنند.
6. Media3 موتور اول است؛ در صورت شکست، LibVLC با چند ترکیب منبع و رمزگشا امتحان می‌شود.
7. برای مسیر پخش وب/جریان جایگزین، MainActivity درخواست خصوصی `https://localhost/__vyra_media__/...` را رهگیری می‌کند و Range را فقط وقتی می‌پذیرد که طول واقعی قابل اتکا باشد.

---

## ۴. یافته‌های مهم و اولویت‌بندی

### P0 — مسدودکنندهٔ انتشار: Build نهایی هنوز اثبات نشده است

**یافته:** در بسته، تست سورس و لاگ‌های اصلاح خطا وجود دارد، اما مدرک اجرای موفق آخرین Clean Build و تولید APK وجود ندارد.

**شواهد:**
- `README_FA.md` ریشه، خطوط ۵۲ تا ۷۰، صریحاً می‌گوید APK در محیط آماده‌سازی ساخته نشده است.
- `Archive-Android-Source/README_FA.md` خطوط ۱۶۰ تا ۱۶۶ همین محدودیت را ثبت می‌کند.
- گزارش‌های اصلاح قبلی نشان می‌دهند تست‌های متنی پیش‌تر از خطاهای واقعی Kotlin و Java عبور کرده بودند؛ از جمله خطای `showToast` و استفادهٔ اشتباه از `MediaPlayer.setRate(float)` به‌عنوان boolean.
- لاگ نهایی موجود ۳۵ تست موفق را نشان می‌دهد، نه تکمیل Gradle.

**اقدام لازم:** Workflow را از روی Commit فعلی و Clean Checkout اجرا کن. فقط وقتی مرحلهٔ `assembleDebug` تمام شد، فایل `VYRA-debug.apk` و `SHA256SUMS.txt` در Artifact ساخته شدند و APK با موفقیت نصب شد، این مورد بسته می‌شود.

### P1 — ریسک بالای حافظه در خروجی ZIP، دانلود و اشتراک‌گذاری

**یافته:** مسیر پخش مستقیم از هارد کم‌حافظه طراحی شده، ولی مسیرهای خروجی گرفتن هنوز فایل‌ها را به Blob کامل در حافظهٔ WebView تبدیل می‌کنند.

**شواهد:**
- `src/native-drive-bridge.js:73-105`: `NativeFileHandle.getFile()` تمام فایل را در قطعات یک مگابایتی می‌خواند، قطعات را در آرایه نگه می‌دارد و در پایان یک `File` کامل می‌سازد. در مسیر Base64، داده هم در Native و هم در JS موقتاً نسخه‌های اضافی دارد.
- `www/js/archive-app.js:3894-3904`: دانلود ویدئو ابتدا `resolveVideoBlob()` را اجرا می‌کند و سپس Object URL می‌سازد.
- `www/js/archive-app.js:3914-3927`: اشتراک‌گذاری نیز کل ویدئو را به Blob و سپس File تبدیل می‌کند.
- `www/js/archive-app.js:4224-4245`: `collectArchiveData()` تمام عکس‌ها و ویدئوهای بیرونی را به‌صورت Blob به رکوردها اضافه می‌کند و تا پایان جمع‌آوری نگه می‌دارد.
- `www/js/archive-app.js:4073-4206`: سازندهٔ ZIP، Blobهای ورودی را در `localParts` جمع و در پایان یک Blob خروجی می‌سازد.

**اثر:** آرشیوی که در پخش مستقیم یک ویدئوی چندگیگابایتی را بدون خواندن کامل در JS اجرا می‌کند، ممکن است هنگام Backup، Export، Download یا Share به‌علت چندبرابر شدن حافظهٔ موقت متوقف شود یا WebView بسته شود. این موضوع به‌خصوص روی گوشی کم‌RAM مهم است.

**راه‌حل پیشنهادی:**
1. برای ZIP از یک Zip Writer واقعیِ stream-based استفاده شود؛ ورودی هر فایل به‌صورت Stream خوانده و خروجی به WritableStream نوشته شود.
2. در Android بهتر است عملیات ZIP در Native انجام شود: Content URIهای منبع از SAF خوانده شوند و خروجی ZIP مستقیماً در URI مقصد/فایل موقت نوشته شود. CRC و Central Directory به‌شکل مرحله‌ای محاسبه شوند.
3. دانلود ویدئوی منفرد از مسیر Native و مقصد انتخابی کاربر انجام شود؛ نه `getFile()` و Blob کامل.
4. Share با Content URI امن و مجوز موقت خواندن پیاده‌سازی شود.
5. تست فشار حافظه با فایل‌های واقعی چندگیگابایتی اضافه شود.

### P1 — جایگزینی فایل روی SAF و بازیابی در حالت شکست

**یافته:** منطق Commit فایل موجود، ابتدا نسخهٔ قبلی را به Backup مخفی تغییر نام می‌دهد یا کپی می‌کند، سپس فایل جدید را Commit می‌کند. این طراحی از حذف فوری نسخهٔ قبلی جلوگیری می‌کند؛ اما رفتار واقعی Rename/Copy/Restore در DocumentsProviderهای مختلف یکسان نیست.

**شواهد:** `ExternalDrivePlugin.java:1116-1182`.

در بعضی مسیرهای خطا، بازیابی Backup تلاش می‌شود؛ اگر Restore هم شکست بخورد، خطای آن به خطای اصلی ضمیمه و Backup مخفی باقی می‌ماند. کد متن هشدار را نمایش می‌دهد، ولی ابزار بازیابی خودکار یا فهرست‌کردن Backupهای باقی‌مانده وجود ندارد.

**اقدام لازم:**
- یک Recovery Journal کوچک برای هر عملیات جایگزینی داشته باش.
- در شروع بعدی برنامه، فایل‌های `.archive-part-*` و `.archive-backup-*` را شناسایی کن؛ قبل از هر پاک‌سازی، وضعیت Manifest و فایل نهایی را بررسی کن.
- Restore شکست‌خورده را در UI قابل مشاهده کن؛ صرفاً در Logcat یا Console باقی نماند.
- قطع کابل/هارد را در حین نوشتن، Rename، Copy و Restore شبیه‌سازی کن.

### P1 — اثبات سازگاری واقعی پلیر و Compose

**یافته:** منطق Native پلیر گسترده است و چند خطای کامپایل قبلی در سورس اصلاح شده‌اند؛ اما وجود تست‌های regex جای کامپایل و تست اجرای واقعی را نمی‌گیرد.

**شواهد:**
- `NativeVideoPlayerActivity.java`: Media3، ماتریس LibVLC، انتخاب ترک، صف، PiP، Gesture و lifecycle.
- `VyraPlayerCompose.kt`: کنترل‌های بالا/وسط/پایین، Sheetها و ژست‌ها.
- `VyraPlayerButton.kt`: مدیریت Press/Release با `LaunchedEffect(interactionSource)`.
- `tests/source-smoke.test.mjs:239-369`: تست‌ها ساختار، importها، نام تابع‌ها و چند قرارداد حساس را جست‌وجو می‌کنند؛ رفتار واقعی Compose را اجرا نمی‌کنند.

**اقدام لازم:** Build واقعی Kotlin و Java، سپس تست روی چند دستگاه و چند DocumentsProvider. موارد ضروری: MP4/H.264، HEVC، MKV با چند ترک، زیرنویس داخلی، فایل حجیم، قطع هارد، چرخش، PiP، Seek، لمس طولانی، زوم و تغییر موتور پخش.

### P2 — نشست‌های Native بدون مهلت انقضا و سقف هم‌زمانی

**یافته:** `readSessions` و `writeSessions` تا زمان `endRead`/`abortWrite` یا از بین رفتن Plugin نگهداری می‌شوند. اگر WebView یا منطق JS قبل از بستن نشست از کار بیفتد، Stream/Descriptor می‌تواند تا زمان بسته‌شدن Plugin باقی بماند. سقف مشخصی برای تعداد نشست‌های باز هم دیده نمی‌شود.

**شواهد:** `ExternalDrivePlugin.java:965-1110` و `1294-1311`؛ سمت JS در `src/native-drive-bridge.js:73-141`.

**اقدام لازم:** زمان آخرین فعالیت برای هر نشست، Timeout بیکاری، حداکثر تعداد نشست و پاک‌سازی دوره‌ای اضافه شود. همچنین در خطای `write()`، متد `abort()` از سمت JS باید در `finally` تضمین شود؛ در غیر این صورت اتکا به Lifecycle تنها کافی نیست.

### P2 — اعتبارسنجی URI و Grant در مرز Plugin

**یافته:** مسیر اصلی انتخاب هارد Grant خواندن/نوشتن را می‌گیرد و آن را بررسی می‌کند؛ این بخش درست است. اما متد عمومی `persistRoot()` فقط URI را در SharedPreferences ذخیره می‌کند و خودش Grant پایدار را کنترل نمی‌کند. همچنین اگر ذخیرهٔ ترجیح/URI پس از گرفتن Grant جدید شکست بخورد، Release مجوز تازه در Catch به‌صورت صریح انجام نشده است.

**شواهد:** `ExternalDrivePlugin.java:197-230` و `435-446`.

**اقدام لازم:** `persistRoot()` یا حذف شود (اگر دیگر لازم نیست) یا قبل از ذخیره، وجود Grant خواندن/نوشتن پایدار را بررسی کند. در شکست ذخیرهٔ URI جدید، مجوزی که همان عملیات گرفته آزاد شود. URIهای ورودی سایر متدها نیز باید فقط به منابعی محدود شوند که از Root انتخاب‌شده قابل دسترسی‌اند.

### P2 — شکنندگی اسکریپت آماده‌سازی Gradle

**یافته:** `prepare-android.mjs` پروژهٔ Android تولیدشده را با Regex و دست‌کاری متن فایل‌های Groovy Gradle اصلاح می‌کند. این روش فعلاً با قالب مورد انتظار سازگار است، ولی با تغییر قالب Capacitor یا تغییر تورفتگی/ساختار Gradle ممکن است شکست بخورد یا بلوک اشتباه را دست‌کاری کند.

**شواهد:** `scripts/prepare-android.mjs:76-168`؛ به‌ویژه `updateTopLevelBlock()`، `ensureNestedStatement()` و درج Dependencyها.

**اقدام لازم:** تست Idempotency در CI حفظ شود، اما در میان‌مدت Native Template یا Convention Plugin مستقل با نسخهٔ مشخص ساخته شود تا Regex روی Gradle تولیدی کمتر شود. فایل `android/` همچنان تولیدی باقی بماند و منبع قطعی در `android-native/` باشد.

### P2 — مستندات با تعداد تست‌های قدیمی

**یافته:** چند سند هنوز تعداد تست‌های قبلی را ثبت کرده‌اند؛ درحالی‌که فایل لاگ نهایی و اجرای فعلی ۳۵ تست را نشان می‌دهد.

**شواهد:**
- `README_FA.md:64-70` ریشه: ۳۳ تست.
- `Archive-Android-Source/README_FA.md:160-164`: ۳۳ تست.
- `Archive-Android-Source/PATCH_NOTES_FA.md:163-168`: ۳۳ تست.
- `NEXTPLAYER-COMPOSE-COMPILER-FIX_FA.md`: ۳۴ تست در مرحلهٔ قبلی.
- `BUILD-FIX-2-REPORT_FA.md:23-28`: ۳۵ تست.
- `VYRA-NextPlayer-buildfix-v2-tests.log`: ۳۵ تست.

**اقدام لازم:** گزارش‌های تاریخی به‌عنوان تاریخچه باقی بمانند، اما README اصلی به ۳۵ تست فعلی و محدودیت عدم کامپایل APK در این بسته اشاره کند. بهتر است تعداد تست‌ها در README دستی تکرار نشود و از لاگ CI به‌عنوان خروجی مرجع استفاده شود.

### P2 — سخت‌سازی Workflow و پوشش Pull Request

**یافته:** Workflow با هر Push و اجرای دستی اجرا می‌شود؛ دسترسی `contents: read` محدود است و لاگ شکست و APK موفق را Artifact می‌کند. این پایه خوب است. بااین‌حال Actionها با Tagهایی مانند `@v4` و `@v6` ارجاع داده شده‌اند، نه SHA ثابت؛ همچنین رویداد `pull_request` صریح وجود ندارد.

**شواهد:** `.github/workflows/android-build.yml:3-88`.

**اقدام لازم:** Actionهای ثالث به Commit SHA ثابت Pin شوند؛ `pull_request` اضافه شود؛ در صورت نیاز با `paths` اجرای بیهوده محدود شود. چون فعلاً Secret انتشار تعریف نشده، اجرای PR با مجوز read-only مناسب است.

---

## ۵. بررسی فایل‌به‌فایل و پوشه‌به‌پوشه

### ریشهٔ مخزن

| فایل | نقش و نتیجهٔ بررسی |
|---|---|
| `.github/workflows/android-build.yml` — ۸۹ خط | زنجیرهٔ CI روشن است: Node 22، JDK 21، Android SDK 36، npm ci، Gradle cache، Build و Artifact. مدیریت لاگ شکست خوب است. پیشنهاد: pin کردن Actionها با SHA و افزودن Pull Request trigger. |
| `README_FA.md` — ۷۰ خط | راهنمای قرار دادن ساختار در ریشهٔ GitHub و اجرای Build واضح است. دو بار تصریح می‌کند APK هنوز در بسته ساخته نشده. بخش تست ۳۳/۳۳ قدیمی است و باید با وضعیت جدید هماهنگ شود. |
| `BUILD-FIX-REPORT_FA.md` — ۳۰ خط | تاریخچهٔ خطای `showToast` و اصلاح آن را مستند می‌کند. خوب است که خطای واقعی Java از تست‌های قبلی تفکیک شده. |
| `BUILD-FIX-2-REPORT_FA.md` — ۳۵ خط | خطای `setRate()` و نوع بازگشتی `void` را ثبت می‌کند؛ برای جلوگیری از برگشت همان خطا مفید است. |
| `NEXTPLAYER-COMPOSE-COMPILER-FIX_FA.md` — ۳۲ خط | اصلاح Importهای Compose، ارث‌بری `ComposeView` و API مربوط به Insets را مستند می‌کند. این گزارش مرحله‌ای و تاریخی است، نه اثبات Build فعلی. |
| `VYRA-NextPlayer-buildfix-v2-tests.log` — ۲۲۰ خط | لاگ TAP تست‌های آخر: ۳۵ موفق، صفر شکست. |
| `VYRA-NextPlayer-buildfix-v2-verify.log` — ۱ خط | موفقیت بررسی سورس را ثبت می‌کند. |

### `Archive-Android-Source/` — تنظیمات و مستندات

| فایل | نتیجهٔ بررسی |
|---|---|
| `.gitignore` — ۸ خط | `node_modules/`، `android/`، `release/`، `.gradle/`، `local.properties` و فایل‌های keystore را کنار می‌گذارد. برای پروژهٔ تولیدی Capacitor درست است؛ کلید انتشار نباید Commit شود. |
| `README_FA.md` — ۱۶۶ خط | پیش‌نیازها، مسیر Build، معماری هارد، پلیر، محدودیت‌ها و تست‌های پیش از انتشار را شرح می‌دهد. سند مفیدی است؛ تعداد تست‌ها و چند بخش تاریخی قدیمی هستند. |
| `PATCH_NOTES_FA.md` — ۱۷۹ خط | تاریخچهٔ تغییرات معماری وب، واردسازی Native، SAF، پلیر Compose و اصلاحات Build را دارد. تفکیک محدودیت‌ها و تغییرات مفید است؛ تست ۳۳/۳۳ باید به‌عنوان مرحلهٔ تاریخی مشخص بماند. |
| `package.json` — ۲۵ خط | اسکریپت‌های Build و Test تفکیک شده‌اند؛ Node حداقل ۲۲ لازم است. نسخه‌های Capacitor با `^8.7.0` و esbuild با `^0.28.2` تعریف شده‌اند. |
| `package-lock.json` — ۱۶۴۲ خط | نسخه‌های حل‌شده را ثابت می‌کند: Capacitor 8.7.1 و esbuild 0.28.2. استفاده از `npm ci` به‌جای نصب شناور نقطهٔ قوت است. |
| `capacitor.config.json` — ۱۱ خط | شناسه `com.vyra.archive`، نام VYRA، مسیر `www`، Mixed Content خاموش و WebView Debugging خاموش است. خاموش بودن Debugging امنیت را بهتر می‌کند، ولی Remote Inspect را در Buildهای Debug هم محدود می‌کند. گزینهٔ آن در پیکربندی Capacitor معتبر است. |

### `android-native/` — سورس قطعی Android

| فایل | نتیجهٔ بررسی |
|---|---|
| `ExternalDrivePlugin.java` — ۱۳۶۶ خط | مهم‌ترین مرز SAF/OTG است: انتخاب پوشه و مجوز پایدار، فهرست فایل‌ها، خواندن/نوشتن Chunk، انتقال مستقیم Content URI، ساخت Stream و رهگیری Range، حل صف پخش، Backup/Replace فایل و پاک‌سازی Lifecycle. طراحی کلی قوی است. ریسک‌های اصلی: نشست‌های بدون Timeout، پیچیدگی Restore فایل و اعتبارسنجی کامل Grant در `persistRoot()`. |
| `MainActivity.java` — ۳۳ خط | ابتدا پلاگین را ثبت می‌کند، سپس BridgeWebViewClient را حفظ کرده و فقط مسیر رسانهٔ خصوصی VYRA را رهگیری می‌کند. سطح تغییر محدود و مناسب است. |
| `NativeVideoPlayerActivity.java` — ۱۴۱۳ خط | Activity پلیر Native است. Media3 موتور اول و LibVLC مسیر جایگزین با ماتریس HW/SW و FD/URI است. کنترل ترک، سرعت، صف، PiP، وضعیت سیستم و Gesture دارد. فایل بسیار بزرگ شده و برخی کنترل‌های قدیمی در کنار Compose باقی مانده‌اند. MediaSession/Foreground Service و پخش پس‌زمینه در محدودهٔ فعلی نیست. |
| `VyraPlayerCompose.kt` — ۱۱۲۲ خط | رابط سه‌ناحیه‌ای پلیر، Sheetها، صف و Gesture Surface را پیاده می‌کند. استفاده از `rememberUpdatedState` و جداسازی دادهٔ Gesture از Compose State برای جلوگیری از Recompositionهای پرتعداد مناسب است. تست‌ها فعلاً رفتاری نیستند و باید با دستگاه واقعی تکمیل شوند. |
| `VyraPlayerButton.kt` — ۹۴ خط | دکمهٔ Compose سفارشی با مدیریت Interaction؛ Collector به `interactionSource` وابسته است تا Refreshهای وضعیت پخش، لمس در حال انجام را قطع نکنند. خوب طراحی شده است. |

### `src/` و `www/`

| فایل | نتیجهٔ بررسی |
|---|---|
| `src/native-drive-bridge.js` — ۲۷۸ خط | API سازگار با File System Access را روی پلاگین SAF می‌سازد. خواندن و نوشتن Chunk دارد و پایان Read در `finally` انجام می‌شود. `getFile()` کل فایل را در حافظه Materialize می‌کند؛ برای ویدئوی حجیم نباید در خروجی و Share استفاده شود. |
| `www/native-drive-adapter.js` — ۱ خط Minified | خروجی تولیدی esbuild است؛ نباید دستی ویرایش شود. `build-bridge.mjs` آن را از `src/native-drive-bridge.js` بازتولید می‌کند. |
| `www/index.html` — ۴۲۷ خط | ساختار RTL، صفحه‌ها، مودال‌ها، نوار پیمایش و ترتیب اسکریپت‌ها را تعریف می‌کند. بوت تم در Head برای جلوگیری از Flash تم انجام می‌شود. ۱۷۰ شناسهٔ HTML یکتا بررسی شد و تکراری پیدا نشد؛ شناسه‌های Empty/Retry که در بررسی سادهٔ ID دیده نمی‌شدند، در زمان Render به‌صورت Dynamic ساخته می‌شوند. |
| `www/css/app.css` — ۲۶۰۳ خط | تم روشن/تیره، طراحی شیشه‌ای، کارت‌ها، مودال‌ها، موبایل و حالت‌های کم‌مصرف را پوشش می‌دهد. تعداد سطوح Blur زیاد است، ولی حالت‌های `performance-mode` و `native-hdd-mode` و `prefers-reduced-motion` و محدودیت DPR برای کاهش هزینه وجود دارند. بدون Performance Profile روی دستگاه نمی‌توان ادعای بدون لگ کرد. |
| `www/js/archive-app.js` — ۵۰۹۱ خط | هستهٔ برنامه: IDB و Migration، اتصال هارد، Manifest، بازیابی ساختار قدیمی، مدیریت شخصیت و ویدئو، Cache، پیش‌نمایش، جست‌وجو، UI، واردسازی، حذف، پخش، دانلود، Share و ZIP. منطق اصلی حفظ اطلاعات خوب است، اما فایل بزرگ و چندمسئولیتی است و خروجی Blobمحور برای آرشیو حجیم ریسک حافظه دارد. در بلندمدت به ماژول‌های مستقل Storage، Manifest، Media، Export و UI تقسیم شود. |
| `www/js/refractive-dock.js` — ۱۲۲۸ خط | نوار شیشه‌ای WebGL2، Shader، فیزیک Tab، Resize، Page Visibility و بازیابی Context را مدیریت می‌کند. اگر GPU/ WebGL مناسب نباشد یا حالت Performance فعال باشد، fallback CSS/Native دارد. بازیابی `webglcontextrestored` در کد دیده شد؛ این نقطهٔ قوت است. |
| `www/js/audio-feedback.js` — ۲۸۵ خط | افکت صوتی WebAudio را بدون فایل صوتی خارجی تولید می‌کند. ساخت AudioContext پس از تعامل کاربر، محدودکنندهٔ تکرار و بی‌صدا شدن هنگام پخش ویدئو دارد. وابستگی حیاتی به ذخیره‌سازی ندارد و در صورت نبود AudioContext از کارکرد اصلی نمی‌کاهد. |

### `scripts/`، `tests/` و مجوزها

| فایل | نتیجهٔ بررسی |
|---|---|
| `scripts/build-android.mjs` — ۸۱ خط | Orchestrator اصلی Build است و مراحل را به ترتیب ثابت اجرا می‌کند. اگر `android/app/build.gradle` موجود نباشد پروژه را با Capacitor می‌سازد؛ بعد از `cap sync` سورس قطعی Native را دوباره اعمال می‌کند و در پایان APK را کپی می‌کند. بررسی APK فعلاً فقط وجود فایل و اندازهٔ بیش از ۱KB است؛ باید شناسه، امضا و اطلاعات SDK هم بررسی شوند. |
| `scripts/prepare-android.mjs` — ۲۲۱ خط | Java/Kotlinها را در مسیر Package کپی می‌کند، Gradle/Compose/Media3/LibVLC و Manifest را اصلاح می‌کند. تکرارپذیری در اسناد گزارش شده، اما اصلاح فایل Groovy با Regex در برابر تغییر قالب Capacitor آسیب‌پذیر است. |
| `scripts/build-bridge.mjs` — ۱۴ خط | esbuild را برای ساخت Bridge به IIFE Minified با Target Chrome 70 اجرا می‌کند. خروجی و ورودی مشخص‌اند. |
| `scripts/verify-source.mjs` — ۵۶ خط | نحو JS، Inline Bootstrap، وجود CSS و ارجاع اسکریپت‌ها، appId و package Java را بررسی می‌کند. Java/Kotlin، CSS و HTML را از نظر معنایی/کامپایل واقعی اعتبارسنجی نمی‌کند. |
| `tests/source-smoke.test.mjs` — ۳۷۰ خط | ۳۵ تست قراردادی برای معماری، متدهای Native، SAF، Compose، صف، Gesture و خطاهای شناخته‌شده دارد. بیشتر Assertionها Regex هستند؛ تست واحد رفتاری یا Instrumentation نیستند. |
| `build-android.sh` — ۱۸ خط | پیش‌نیاز Node 22 و npm ci را بررسی و Orchestrator اصلی را اجرا می‌کند. ساده و مناسب Linux/macOS است. |
| `build-android.bat` — ۲۹ خط | معادل Windows است. اگر هر دو وابستگی esbuild و Capacitor CLI ناقص باشند، ممکن است `npm ci` دوبار اجرا شود؛ مسئلهٔ عملکردی کوچک است. |
| `third_party/nextplayer/NOTICE.md` — ۱۱ خط | منبع و مجوز GPL-3.0 NextPlayer-derived controls را اعلام می‌کند. |
| `third_party/nextplayer/LICENSE-GPL-3.0.txt` — ۶۷۴ خط | متن کامل GPL-3.0 را نگه می‌دارد. حفظ متن مجوز خوب است؛ برای توزیع APK باید الزامات متناظر سورس و اعلان‌ها نیز رعایت شوند. |

---

## ۶. ارزیابی نسخه‌های فنی و وابستگی‌ها

نسخه‌های پروژه را با مستندات عمومی همان تاریخ تطبیق دادم تا صرفاً به‌خاطر جدید بودن، آن‌ها را مشکل اعلام نکنم:

- Kotlin Gradle Plugin و Compose Compiler Plugin نسخهٔ `2.4.21` منتشر شده‌اند. مستندات Kotlin بازهٔ سازگاری این شاخه را با Gradle و AGP مشخص می‌کند؛ اما باید نسخهٔ واقعی Gradle و AGP تولیدشده توسط Capacitor در CI ثبت شود تا سازگاری دقیق ترکیب پروژه اثبات شود.
- Compose BOM نسخهٔ `2026.04.01` واقعاً Stable است و با Compose 1.11 هم‌راستاست. انتخاب آن با هدف نگه‌داشتن پروژه روی SDK 36 در اسناد پروژه توضیح داده شده است؛ بالا بردن BOM بدون بررسی نیاز `compileSdk` نباید انجام شود.
- Media3 نسخهٔ `1.11.2` در ۲۱ دسامبر ۲۰۲۶ منتشر شده است؛ پس نسخهٔ درج‌شده در پروژه از نظر تاریخ انتشار قدیمی یا ساختگی نیست.
- LibVLC `3.7.8` نیز در مخزن Maven منتشر شده است. کتابخانهٔ حجیمی است؛ اندازه و ABIهای داخل APK نهایی باید اندازه‌گیری شوند و در صورت لزوم Split APK یا App Bundle بررسی شود.

منابع بررسی نسخه‌ها:
- Kotlin Gradle compatibility: https://kotlinlang.org/docs/gradle-configure-project.html
- Compose April 2026 release: https://developer.android.com/blog/posts/whats-new-in-the-jetpack-compose-april-26-release
- Media3 release notes: https://developer.android.com/jetpack/androidx/releases/media3
- LibVLC 3.7.8 artifact: https://mvnrepository.com/artifact/org.videolan.android/libvlc-all/3.7.8
- Capacitor v8 configuration: https://capacitorjs.com/docs/v8/config

**نکته:** وجود نسخه در مخزن عمومی فقط قابل دریافت بودن آن را تأیید می‌کند؛ جایگزین Build واقعی، بررسی وابستگی‌های Transitive و تست دستگاه نیست.

---

## ۷. نقاط قوتی که باید حفظ شوند

1. **هارد به‌عنوان محل اصلی رسانه:** تغییرات آینده نباید عکس‌ها/ویدئوها را بی‌دلیل به حافظهٔ داخلی منتقل کنند.
2. **Manifest مستقل از فایل رسانه:** فهرست و مسیرها روی هارد و دادهٔ واقعی در فایل‌های جدا نگهداری می‌شوند.
3. **عدم پاک‌سازی خودکار Legacy:** `purgeLegacyDeviceContent()` فعلاً No-op است؛ این تصمیم را بدون Migration تأییدشده تغییر نده.
4. **واردسازی مستقیم Native:** مسیر `copyContentUriToDrive` از ContentResolver به SAF کپی می‌کند و از Base64 برای فایل ویدئو استفاده نمی‌کند.
5. **پخش مستقیم با Range:** ویدئو برای شروع پخش به Blob کامل WebView تبدیل نمی‌شود؛ اندازهٔ نامطمئن نیز به Range جعلی تبدیل نمی‌شود.
6. **نسخهٔ قبلی فایل قبل از جایگزینی حفظ می‌شود:** منطق Backup/Replace را حذف یا ساده‌سازی خطرناک نکن.
7. **Native Overlay بعد از `cap sync`:** فایل‌های قطعی Java/Kotlin از `android-native/` بعد از Sync دوباره به Android تولیدشده اعمال می‌شوند.
8. **Fallbackهای رابط و پلیر:** WebGL fallback، حالت Performance، Media3/LibVLC و حالت‌های ورودی مختلف برای پخش، دامنهٔ تحمل خطا را افزایش می‌دهند.
9. **حفظ مجوزها و مستندات:** NOTICE و متن GPL-3.0 در بسته قرار دارند.

---

## ۸. نقشهٔ توسعهٔ پیشنهادی

### مرحلهٔ صفر — تثبیت خط مبنا (اولین کار)

- Commit فعلی را در GitHub Push کن و Workflow را از Clean Checkout اجرا کن.
- در صورت موفقیت، Artifact `VYRA-debug-APK` را بگیر، SHA-256 را ثبت کن و روی گوشی نصب کن.
- در صورت شکست، کل `build-android.log` و گزارش Gradle را نگه دار؛ فقط خطای اول واقعی را اصلاح کن و سپس Build را از نو اجرا کن.
- این اطلاعات را از خروجی CI ذخیره کن: Gradle Wrapper version، AGP version، compileSdk، targetSdk، minSdk، نسخهٔ JDK و نسخهٔ Node.

### مرحلهٔ یک — حفاظت از داده و پایداری SAF

- Recovery Journal برای نوشتن/جایگزینی بساز.
- اسکن Backupهای پنهان و فایل‌های موقت باقی‌مانده را اضافه کن.
- Timeout و سقف نشست برای Read/Write اضافه کن.
- Grantهای Persisted را هنگام شروع برنامه با Root ذخیره‌شده تطبیق بده.
- عملیات حذف/جایگزینی را با قطع ناگهانی OTG آزمایش کن.

### مرحلهٔ دو — اصلاح خروجی حجیم

- Export ZIP را Stream-based یا Native کن.
- Download/Share تک‌ویدئو را بدون Blob کامل انجام بده.
- امکان انتخاب مقصد ZIP با SAF و نمایش فضای آزاد/حجم موردنیاز را اضافه کن.
- هنگام خروجی گرفتن، دکمهٔ Cancel امن و امکان پاک‌سازی فایل موقت داشته باش.
- تست حافظه برای یک آرشیو چند ده گیگابایتی طراحی کن.

### مرحلهٔ سه — تکمیل تست‌های Android

- Unit Test برای Parser بازه‌های HTTP و محاسبات ZIP/CRC.
- تست Providerهای SAF با Length ناشناخته، متادیتای اشتباه، نبود Rename و قطع اتصال.
- Android Instrumentation یا تست دستگاه برای Plugin، Activity، PiP و Lifecycle.
- تست واقعی Compose Gesture روی صفحه کوچک، نرخ نوسازی متفاوت، TalkBack و چرخش.
- ماتریس کدک/Container و گزارش موتور فعال برای هر فایل.

### مرحلهٔ چهار — آماده‌سازی محصول

- اگر پخش در پس‌زمینه موردنیاز است، MediaSession و Foreground Service و Notification کنترل پخش اضافه شود؛ در غیر این صورت محدودیت فعلی در UI و مستندات واضح بماند.
- مسیر Release و امضای امن را با GitHub Secrets یا محیط انتشار جدا بساز؛ keystore داخل مخزن قرار نگیرد.
- APK را با `apksigner`، `aapt`/`apkanalyzer` از نظر امضا، appId، نسخه، SDK و ABI بررسی کن.
- گزارش مجوزها/SBOM وابستگی‌ها بساز و الزامات GPL-3.0 برای توزیع را نهایی کن.

---

## ۹. قرارداد توسعه از این به بعد

این قواعد باید در تمام تغییرات آینده رعایت شوند تا داده و مسیر Build خراب نشوند:

1. **منبع قطعی Native فقط `android-native/` است.** فایل‌های داخل `android/` تولیدی‌اند و نباید به‌عنوان منبع اصلی ویرایش شوند.
2. **منبع قطعی Bridge فقط `src/native-drive-bridge.js` است.** فایل `www/native-drive-adapter.js` با اسکریپت Build تولید می‌شود.
3. **هیچ‌وقت دادهٔ موجود هارد را برای آزمایش پاک نکن.** Migration باید نسخه‌دار، قابل برگشت و بدون حذف خودکار Legacy باشد.
4. **محتوای ویدئو را برای واردسازی یا پخش به Base64/Blob کامل در WebView منتقل نکن.** فقط عملیات محدود و ضروری که راهکار Stream یا Native ندارد باید از این مسیر استفاده کند.
5. **بعد از هر تغییر وب یا Bridge:** `node scripts/verify-source.mjs` و `node --test tests/source-smoke.test.mjs` اجرا شوند.
6. **بعد از هر تغییر Java/Kotlin/Gradle/Manifest:** GitHub Actions باید Clean Build شود؛ تست Regex به‌تنهایی معیار پذیرش نیست.
7. **بعد از Build موفق:** APK باید نصب و سناریوی مرتبط روی گوشی واقعی و هارد واقعی آزمایش شود.
8. **در اصلاح یک باگ، بخش‌های سالم و نامرتبط بازنویسی نشوند.** تغییر کوچک، قابل اندازه‌گیری و دارای تست رگرسیون باشد.
9. **خطاها باید با فایل و خط واقعی گزارش شوند.** خطای JS، خطای Gradle Configuration، خطای Kotlin، خطای Java و خطای زمان اجرا از هم جدا شوند.

---

## ۱۰. معیار پذیرش نسخهٔ بعدی

نسخهٔ بعدی زمانی قابل قبول است که تمام موارد زیر برقرار باشند:

- [ ] Workflow از Clean Checkout موفق شود.
- [ ] APK غیرخالی تولید و SHA-256 آن ثبت شود.
- [ ] APK روی گوشی نصب و برنامه باز شود.
- [ ] انتخاب هارد و حفظ مجوز پس از Force Stop و Restart موفق باشد.
- [ ] افزودن/ویرایش شخصیت و عکس، افزودن ویدئو و نمایش مجدد بعد از Restart درست کار کند.
- [ ] قطع OTG وسط Import/Write باعث خراب شدن Manifest یا حذف نسخهٔ قبلی نشود.
- [ ] پخش مستقیم از هارد با Media3 و Fallback به LibVLC آزمایش شود.
- [ ] صف، Seek، سرعت، انتخاب ترک، ژست‌ها، Rotation و PiP آزمایش شوند.
- [ ] خروجی ZIP، Download و Share با فایل حجیم بدون OOM انجام شوند.
- [ ] حذف‌ها و فایل‌های یتیم قابل شناسایی و بازیابی/پاک‌سازی باشند.
- [ ] تمام تست‌های سورس و تست‌های جدید Android سبز باشند.
- [ ] مجوزهای کدهای ثالث و روش توزیع Release مشخص شده باشد.

---

## ۱۱. جمع‌بندی نهایی

VYRA از نظر معماری اصلی پایهٔ مناسبی دارد و لازم نیست برای توسعهٔ بعدی از نو نوشته شود. مسیر درست، حفظ طراحی HDD-first و SAF/Native است و سپس بستن شکاف‌های آزمون و پایداری است.

**اولویت‌ها به‌ترتیب:**

1. اثبات Clean Build و تولید APK از GitHub Actions؛
2. اصلاح Export/ZIP/Download برای جلوگیری از بارگذاری کل ویدئوها در حافظه؛
3. مقاوم‌سازی Commit/Restore و نشست‌های SAF؛
4. تست واقعی پلیر و Compose روی گوشی و هارد؛
5. تکمیل CI، مستندات و مسیر Release.

این گزارش باید مرجع تصمیم‌گیری توسعه باشد. پیش از هر تغییر بزرگ، ابتدا بخش مرتبط همین گزارش و قراردادهای توسعهٔ بخش ۹ بررسی شوند؛ بعد تغییر محدود انجام شود و معیارهای پذیرش بخش ۱۰ اجرا شوند.
