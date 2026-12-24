# گزارش اصلاح خطای کامپایل پلیر NextPlayer در VYRA

## نتیجه بررسی لاگ

خطا در مرحله `:app:compileDebugKotlin` و داخل فایل تولیدشده `VyraPlayerCompose.kt` رخ داده است. مراحل بررسی سورس و هر ۳۳ تست قبلی موفق بوده‌اند؛ شکست فقط هنگام کامپایل Kotlin اتفاق افتاده است.

## خطاهای اصلاح‌شده

1. `awaitFirstDown` از پکیج اشتباه import شده بود. import به `androidx.compose.foundation.gestures` منتقل شد.
2. `awaitPointerEvent` به‌اشتباه به‌عنوان تابع top-level import شده بود؛ این تابع در scope اشاره‌گر قابل دسترسی است و import نادرست حذف شد.
3. `detectTapGestures` با import صریح از `androidx.compose.foundation.gestures` فراخوانی می‌شود؛ خطاهای زنجیره‌ای `it` و `tryAwaitRelease` نیز از همین مورد ناشی می‌شدند.
4. `VyraPlayerOverlayView` مستقیماً از `ComposeView` ارث‌بری می‌کرد، در حالی که `ComposeView` در نسخهٔ استفاده‌شده final است. اکنون Overlay از `FrameLayout` ارث می‌برد و یک `ComposeView` تمام‌صفحه را به‌عنوان فرزند میزبانی می‌کند. APIهای `updateTitle` و `updatePlayback` حفظ شده‌اند.
5. پارامتر `windowInsets` برای نسخهٔ Material 3 دریافت‌شده در Build وجود نداشت. به API جاری `contentWindowInsets = { WindowInsets.navigationBars }` تغییر داده شد.
6. مقادیر افقی و عمودی ژست قبل از مقایسه به‌صورت صریح `Float` تعیین می‌شوند تا مقایسهٔ جهت حرکت بدون ابهام نوعی انجام شود.

## محدوده تغییرات

- `Archive-Android-Source/android-native/VyraPlayerCompose.kt`
- `Archive-Android-Source/tests/source-smoke.test.mjs`

هیچ تغییری در منطق آرشیو، پایگاه داده، SAF/OTG، Media3، LibVLC، شناسهٔ بسته، یا Workflow ساخت اعمال نشده است.

## اعتبارسنجی انجام‌شده

- `node scripts/verify-source.mjs`: موفق.
- بررسی نحوی اسکریپت‌های `prepare-android.mjs`، `build-android.mjs` و تست‌ها با `node --check`: موفق.
- `node --test tests/source-smoke.test.mjs`: **۳۴ از ۳۴ تست موفق**.
- بررسی کامپایل کامل Gradle/APK در این محیط انجام نشد: نصب وابستگی‌های npm با timeout متوقف شد و Android SDK در محیط محلی موجود نبود. بنابراین موفقیت Build نهایی APK هنوز تأیید نشده است و باید در GitHub Actions تأیید شود.

## روش اعمال نسخه اصلاح‌شده

محتویات این ZIP را در ریشهٔ مخزن VYRA استخراج و فایل‌ها را commit/push کنید. سپس Workflow اندروید را اجرا کنید. در صورت بروز خطای تازه، لاگ جدید لازم است؛ خطاهای موجود در گزارش اولیه در سورس این بسته اصلاح شده‌اند.
