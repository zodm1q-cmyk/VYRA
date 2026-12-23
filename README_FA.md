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

## نکتهٔ مهم

این بسته سورس و خط لولهٔ ساخت را اصلاح می‌کند؛ APK در محیط آماده‌سازی این بسته کامپایل نشده است، چون Android SDK و دسترسی دانلود وابستگی‌ها در آن محیط موجود نبود. ابتدا نتیجهٔ GitHub Actions را بررسی کن و سپس APK را روی گوشی و هارد واقعی آزمایش کن. جزئیات اصلاحات و محدودیت‌های تست در `Archive-Android-Source/PATCH_NOTES_FA.md` و `Archive-Android-Source/README_FA.md` آمده‌اند.


## اصلاح خطای کامپایل Native

در آخرین اجرای Clean Build، خطای تعریف‌نشدن `showToast` در پخش‌کننده بومی برطرف شده و تست بازگشتی برای جلوگیری از تکرار آن اضافه شده است. در صورت شکست Build، Workflow فایل لاگ کامل و گزارش Gradle را نیز به‌صورت Artifact تشخیصی منتشر می‌کند. گزارش کامل در `BUILD-FIX-REPORT_FA.md` قرار دارد.
