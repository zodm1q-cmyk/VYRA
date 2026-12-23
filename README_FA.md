# VYRA — بستهٔ آمادهٔ GitHub

این بسته شامل سورس اصلاح‌شدهٔ برنامه و GitHub Actions است.

## نصب در مخزن GitHub

1. از مخزن فعلی GitHub یک شاخهٔ جدید بساز یا از آن نسخهٔ پشتیبان بگیر.
2. محتویات این پوشه را در ریشهٔ مخزن GitHub قرار بده؛ یعنی پوشهٔ `.github` باید مستقیماً در ریشه باشد و سورس اپ در `Archive-Android-Source/` قرار بگیرد.
3. فایل‌ها را Commit و Push کن. Workflow با هر Push به هر شاخه اجرا می‌شود؛ اجرای دستی نیز از Actions → Build VYRA Android APK → Run workflow فعال است.
4. پس از موفقیت Workflow، از بخش Artifacts فایل `VYRA-debug-APK` را دریافت کن. داخل آن `VYRA-debug.apk` و `SHA256SUMS.txt` قرار دارد.

ساختار مورد انتظار:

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
└── README_FA.md
```

## ساخت محلی با یک فرمان

Linux/macOS از ریشهٔ مخزن:

```bash
./Archive-Android-Source/build-android.sh
```

Windows از ریشهٔ مخزن:

```bat
Archive-Android-Source\build-android.bat
```

پیش‌نیاز ساخت محلی Node.js 22+، JDK 21 و Android SDK Platform 36 / Build Tools 36.0.0 به‌همراه دسترسی اینترنت است.

## پلیر جدید بر پایهٔ NextPlayer

در این نسخه رابط پلیر Native ویدئوهای هارد خارجی با الگوی سه‌ناحیه‌ای NextPlayer و Jetpack Compose بازطراحی شده است. Media3 و LibVLC موجود VYRA حفظ شده‌اند؛ سورس کامل و سرویس پخش NextPlayer وارد برنامه نشده‌اند. امکانات فعلی شامل ژست‌های Seek/صدا/روشنایی، زوم دو انگشتی، سرعت ۰٫۲۵× تا ۸×، صف پخش، انتخاب ترک، Repeat/Shuffle، قفل، چرخش و PiP است. ناحیهٔ ژست‌ها طوری تنظیم شده که نوار زمان و دکمه‌های بالایی لمس و Drag اختصاصی خود را حفظ کنند؛ کنترل‌های بالا در صفحه‌های باریک نیز به منوی بیشتر جمع می‌شوند. جزئیات و قابلیت‌های باقی‌مانده در `Archive-Android-Source/README_FA.md` و `PATCH_NOTES_FA.md` آمده‌اند.

**نکتهٔ مجوز:** رابط جدید از سورس NextPlayer با GPL-3.0 اقتباس شده است. فایل مجوز و اعلان منبع در `Archive-Android-Source/third_party/nextplayer/` قرار دارد؛ پیش از توزیع نسخهٔ مشتق‌شده الزامات مجوز باید رعایت شوند.

## نکتهٔ مهم

این بسته سورس و خط لولهٔ ساخت را اصلاح می‌کند؛ APK در محیط آماده‌سازی این بسته کامپایل نشده است، چون Android SDK و دسترسی دانلود وابستگی‌ها در آن محیط موجود نبود. ابتدا نتیجهٔ GitHub Actions را بررسی کن و سپس APK را روی گوشی و هارد واقعی آزمایش کن. جزئیات اصلاحات و محدودیت‌های تست در `Archive-Android-Source/PATCH_NOTES_FA.md` و `Archive-Android-Source/README_FA.md` آمده‌اند.


## اصلاح خطای کامپایل Native

در آخرین اجرای Clean Build، خطای تعریف‌نشدن `showToast` در پخش‌کننده بومی برطرف شده و تست بازگشتی برای جلوگیری از تکرار آن اضافه شده است. در صورت شکست Build، Workflow فایل لاگ کامل و گزارش Gradle را نیز به‌صورت Artifact تشخیصی منتشر می‌کند. گزارش کامل در `BUILD-FIX-REPORT_FA.md` قرار دارد.

گزارش ادغام پلیر NextPlayer و وضعیت تست‌های این مرحله در `Archive-Android-Source/PATCH_NOTES_FA.md` ثبت شده است. APK نهایی هنوز در این محیط کامپایل نشده و باید از GitHub Actions تولید و سپس روی دستگاه واقعی آزمایش شود.


## اعتبارسنجی سورس نسخهٔ پلیر

- بررسی سورس و فایل‌های وب: موفق.
- تست‌های قرارداد و یکپارچگی: ۳۳ از ۳۳ موفق.
- آماده‌سازی Gradle/Manifest در قالب Android آزمایشی، دو بار متوالی و بدون تغییر تکراری: موفق.
- Kotlin parser check: هیچ خطای نحوی/ساختاری Kotlin مشاهده نشد؛ اما کامپایل کامل AndroidX/Compose به‌دلیل نبود Android SDK و وابستگی‌های Gradle در محیط انجام نشد.
- APK نهایی ساخته نشده است؛ نتیجهٔ Build باید از GitHub Actions تأیید شود.
