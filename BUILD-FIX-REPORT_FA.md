# گزارش اصلاح خطای دوم Clean Build در VYRA

## علت قطعی

در اجرای 2026-12-23، هر 24 تست سورس موفق شدند. Capacitor پروژه Android را از صفر ساخت، فایل‌های وب را کپی کرد، `prepare-android.mjs` لایه Native را نصب کرد و `cap sync android` نیز موفق بود. شکست در مرحله `:app:compileDebugJavaWithJavac` رخ داد.

کامپایلر دو بار خطای `cannot find symbol` برای `showToast(...)` در `NativeVideoPlayerActivity.java` خطوط 634 و 673 گزارش کرد. این متد اصلاً در کلاس تعریف نشده بود و import مربوط به `android.widget.Toast` نیز وجود نداشت. این خطا ناشی از ساختار پوشه‌ها یا Workflow نبود؛ کمبود پیاده‌سازی در سورس Native بود که تست‌های قبلی کشف نمی‌کردند.

## اصلاح انجام‌شده

- افزودن `import android.widget.Toast`.
- افزودن `private void showToast(String message)` با بررسی متن خالی و چرخه عمر Activity.
- اجرای Toast روی Main Thread؛ در صورت فراخوانی از Thread دیگر، ارسال کار به `mainHandler`.
- استفاده از Application Context و `Toast.LENGTH_SHORT`.
- افزودن تست بازگشتی که وجود متد، import، فراخوانی `Toast.makeText(...).show()`، مدیریت Main Thread و دو محل استفاده را کنترل می‌کند.
- Workflow اکنون هنگام شکست، build log و گزارش‌های Gradle را به صورت Artifact تشخیصی 7 روزه نگه می‌دارد.

## ارزیابی ساختار

لاگ جدید ثابت می‌کند ساختار ماژولار جدید مشکل ندارد: منبع 8 ماژول JS بررسی شد؛ CSS و JSهای خارجی توسط `index.html` ارجاع شدند؛ تست‌ها 24/24 پاس شدند؛ Capacitor Android را ایجاد کرد؛ فایل‌های Java در مسیر package قرار گرفتند؛ همگام‌سازی دارایی‌های وب کامل شد؛ و کامپایل تا Java پیش رفت.

هشدارهای Gradle درباره `flatDir` فقط Warning بودند و علت شکست نبودند. خطاهای تعیین‌کننده فقط دو فراخوانی به متد تعریف‌نشده `showToast` بودند.

## اعتبارسنجی محلی

- `node --test tests/source-smoke.test.mjs`: باید 25 تست را اجرا کند.
- `node scripts/verify-source.mjs`: بررسی نحو و دارایی‌های وب.
- ZIP با ساختار مستقل مخزن بسته‌بندی شده است.

در این محیط Android SDK و وابستگی‌های نصب‌شده برای تکرار Gradle در دسترس نبودند؛ بنابراین این بسته را اصلاح‌شده و تست‌های سورس را قابل اجرا می‌دانیم، اما APK را هنوز کامپایل‌شده اعلام نمی‌کنیم. تأیید نهایی کامپایل باید با GitHub Actions انجام شود.
