# گزارش اصلاح دوم خطای ساخت VYRA

## نتیجه بررسی لاگ جدید

در اجرای جدید، اصلاح Compose موفق بوده است و مرحله `:app:compileDebugKotlin` بدون خطای کامپایل تمام شده است. شکست این بار در `:app:compileDebugJavaWithJavac` و فقط در دو فراخوانی `MediaPlayer.setRate(float)` رخ داده است:

- `NativeVideoPlayerActivity.java` حوالی خط 603: خروجی `setRate(playbackSpeed)` به‌صورت boolean استفاده شده بود.
- همان فایل حوالی خط 718: خروجی `setRate(safeSpeed)` به‌صورت boolean استفاده شده بود.

## علت فنی

در API اندروید LibVLC، امضای `org.videolan.libvlc.MediaPlayer.setRate(float)` از نوع `void` است. این موضوع در سورس Java کتابخانه مشخص است. کد وضعیت تابع C زیرین به‌صورت مقدار برگشتی در این binding جاوا ارائه نشده است؛ بنابراین شرط‌گذاری مستقیم روی `setRate` از نظر Java نامعتبر است.

## تغییر اعمال‌شده

- هر دو فراخوانی boolean نادرست حذف شدند.
- تابع `trySetVlcPlaybackRate(float)` اضافه شد؛ تابع، فراخوانی void را داخل `try/catch` انجام می‌دهد و فقط در صورت بروز RuntimeException شکست را اعلام می‌کند.
- اعمال سرعت در شروع LibVLC و تغییر سرعت از منوی پلیر از همین تابع مشترک استفاده می‌کنند.
- در صورت استثنا، سرعت عادی دوباره امتحان می‌شود و پیام مناسب نمایش داده می‌شود.
- موتورهای Media3 و LibVLC، SAF، ساختار آرشیو و رابط Compose بازنویسی نشده‌اند.
- یک تست رگرسیون برای جلوگیری از برگشت استفاده boolean از `setRate` اضافه شده است.

## اعتبارسنجی انجام‌شده در این محیط

- `node scripts/verify-source.mjs`: موفق.
- `node --test tests/source-smoke.test.mjs`: ۳۵ تست موفق، صفر شکست.
- بررسی ZIP (`unzip -t`): موفق.
- بررسی نهایی کامپایل Gradle/APK در این محیط اجرا نشده است؛ پس نتیجه نهایی Workflow باید بعد از اعمال این بسته تأیید شود.

## فایل‌های تغییرکرده

- `Archive-Android-Source/android-native/NativeVideoPlayerActivity.java`
- `Archive-Android-Source/tests/source-smoke.test.mjs`

بسته بر اساس نسخه قبلی `VYRA-NextPlayer-Integration-v1-Kotlin-Fix.zip` ساخته شده و اصلاح Compose قبلی را نیز حفظ می‌کند.
