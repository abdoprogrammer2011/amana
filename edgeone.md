# دليل نشر أمانة على EdgeOne وإصدار تطبيق Android

يشرح هذا الدليل نشر موقع أمانة على **EdgeOne Makers** (المعروف سابقًا باسم EdgeOne Pages)، ثم إعداد GitHub Actions لبناء ملف APK ونشر تحديثات Android. نشر الموقع ونشر التطبيق خطوتان منفصلتان:

- EdgeOne ينشر تطبيق Next.js من مستودع GitHub.
- GitHub Actions يبني تطبيق Android ويرفعه إلى GitHub Releases.

## قبل البدء

- تأكد أن لديك صلاحية الوصول إلى مستودع [abdoprogrammer2011/amana](https://github.com/abdoprogrammer2011/amana).
- جهّز قاعدة PostgreSQL دائمة للإنتاج. لا تستخدم قاعدة PGlite المحلية أو ملفات `.data` كقاعدة إنتاج على استضافة قد لا تحتفظ بملفاتها بين عمليات النشر.
- احتفظ بملف `.env.local` ومفاتيح التوقيع خارج GitHub. لا ترفع الملف ولا تلصق محتواه في المحادثات أو سجلات Actions.
- جهّز عنوان HTTPS ثابتًا للموقع. سيُستخدم العنوان نفسه داخل تطبيق Android.

## 1. نشر موقع Next.js على EdgeOne

1. افتح [EdgeOne Makers](https://pages.edgeone.ai/) وسجّل الدخول.
2. أنشئ مشروعًا جديدًا باستيراد مستودع GitHub، ثم اختر `abdoprogrammer2011/amana` وفرع `main`. وافق على ربط GitHub عند الطلب.
3. اضبط المشروع كتطبيق **Next.js** من مجلد المستودع الرئيسي. يحدد ملف [`edgeone.json`](./edgeone.json) إعدادات البناء رسميًا لـEdgeOne ويغلب إعدادات البناء في لوحة التحكم:
   - أمر التثبيت: `npm ci`
   - أمر البناء: `npm run build`
   - مجلد المخرجات: `.next`
   - Node.js: `22.21.1`
   - استخدم نشر Next.js كاملًا، ولا تفعّل Static Export أو تضبط `output: 'export'`. التطبيق يعتمد على صفحات ديناميكية وواجهات API.
4. إذا أتاح إعداد إصدار Node.js اختيارًا، استخدم الإصدار الذي تدعمه اعتمادات المشروع؛ يستخدم سير إصدار Android في المستودع Node.js 24.
5. إذا كان هذا نشرًا جديدًا، شغّل `npm run keygen` على جهاز موثوق وخذ القيم الناتجة إلى مخزن أسرار EdgeOne. إذا كان المشروع لديه مفاتيح مستخدمة بالفعل، احتفظ بها ولا تولّد مفاتيح جديدة عشوائيًا؛ تغيير المفاتيح قد يبطل التحقق من أوراق قديمة.
6. أضف متغيرات بيئة الإنتاج من إعدادات المشروع في EdgeOne:
   - `DATABASE_URL`: اتصال PostgreSQL الدائم، بحساب تشغيل محدود الصلاحيات.
   - `SESSION_SECRET` و`PII_KEY`: القيم القوية والفريدة الناتجة من إعداد المشروع.
   - `AMANA_SIGNING_KEYS` و`AMANA_ACTIVE_KEY_ID`: مفاتيح التوقيع الخاصة بالخادم، حسب تنسيق إعداد المفاتيح في المشروع.
   - `NEXT_PUBLIC_AMANA_PUBLIC_KEYS`: مجموعة المفاتيح العامة المقابلة. هذه قيمة عامة تُضمّن للعميل؛ لا تضع المفتاح الخاص في أي متغير يبدأ بـ`NEXT_PUBLIC_`.
   - `AUTO_MIGRATE=false`: لا تشغّل ترحيلات قاعدة البيانات تلقائيًا عند بدء التطبيق.
   - أضف `AMANA_PRIVATE_KEY` أو `NEXT_PUBLIC_AMANA_PUBLIC_KEY` فقط عند الحاجة لدعم إعداد قديم موجود بالفعل.
7. لا تضع `MIGRATION_DATABASE_URL` أو كلمات مرور التهيئة أو `SEED_PASSWORD` في بيئة تشغيل الموقع. `npm run migrate` يطبق تغييرات المخطط فقط ولا يضيف سجلات تجريبية. من جهاز موثوق، أنشئ إعداد `.env.local` محليًا وغير متعقّب يتضمن اتصال المالك في `MIGRATION_DATABASE_URL` وبيانات حساب الإدارة الأول (`PLATFORM_ADMIN_USERNAME` و`PLATFORM_ADMIN_PASSWORD`، بطول 16 حرفًا على الأقل). شغّل `npm run migrate` ثم `npm run bootstrap:admin` مرة واحدة. أمر `npm run seed` خاص ببيانات العرض المحلية، ويرفض الآن العمل مع قاعدة بيانات خارجية أو في بيئة الإنتاج. لا تترك بيانات الاتصال الإنتاجية على جهاز غير موثوق.
8. ابدأ النشر، ثم راجع سجل البناء. بعد نجاحه اختبر تسجيل الدخول وواجهات API و`/api/health`.
9. اربط نطاقك من إعدادات EdgeOne، واتبع قيمة DNS التي يعرضها لك، وانتظر تفعيل شهادة HTTPS. أعد نشر المشروع بعد أي تغيير لمتغيرات البناء أو البيئة.

> لا تستخدم Static Export: توثيق EdgeOne يحدد `.next` كمجلد إخراج افتراضي لتطبيق Next.js، ويدعم SSR وRoute Handlers. وضع التصدير الثابت إلى `out` لا يناسب واجهات التطبيق الخلفية.

## 2. قاعدة البيانات والمهام الخلفية

- يجب أن يتصل `DATABASE_URL` بقاعدة PostgreSQL دائمة ومتاحة من بيئة EdgeOne. استخدم حساب تشغيل لا يملك صلاحيات مالك قاعدة البيانات ولا صلاحية تجاوز RLS.
- نفّذ الترحيلات بحساب `MIGRATION_DATABASE_URL` منفصل ومن بيئة موثوقة، ثم لا تترك بياناته في إعدادات وقت التشغيل.
- يعالج المشروع مهام طباعة PDF/ZIP من خلال عامل مستقل يشغّل `npm run print-worker`. لا تفترض أن نشر Next.js على EdgeOne سيشغّل هذا العامل طويل الأمد تلقائيًا. استضف العامل كخدمة مستقلة دائمة واتصل بقاعدة البيانات نفسها، أو استخدم خدمة مهام مجدولة/طوابير تدعمها بنيتك.
- قاعدة البيانات المحلية أو نظام الملفات المؤقت ليس بديلًا عن PostgreSQL دائم للبيانات التشغيلية.

## 3. إعداد أسرار GitHub لبناء Android

من المستودع على GitHub افتح **Settings → Secrets and variables → Actions** وأضف الأسرار التالية:

| اسم السر | القيمة |
|---|---|
| `AMANA_APP_URL` | عنوان الموقع المنشور مع `https://`، مثل `https://amana.example.com` |
| `ANDROID_KEYSTORE_BASE64` | ملف keystore الخاص بالإصدار بعد تحويله إلى Base64 |
| `ANDROID_KEYSTORE_PASSWORD` | كلمة مرور keystore |
| `ANDROID_KEY_ALIAS` | اسم alias المستخدم داخل keystore |
| `ANDROID_KEY_PASSWORD` | كلمة مرور المفتاح |
| `UPDATE_RELEASE_TOKEN` | اختياري؛ Token محدود بصلاحية `Contents: Read and write` لهذا المستودع فقط |

أنشئ keystore مرة واحدة فقط على جهاز موثوق، واحتفظ بنسخة احتياطية آمنة. في PowerShell:

```powershell
keytool -genkeypair -v -keystore amana-release.jks -alias amana -keyalg RSA -keysize 2048 -validity 10000
$env:ANDROID_KEYSTORE_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\amana-release.jks"))
$env:ANDROID_KEYSTORE_BASE64
```

انسخ قيمة Base64 الظاهرة مباشرة إلى سر GitHub، وأدخل كلمات المرور واسم alias كلًا في السر المناسب. لا تحفظ القيمة في ملف داخل المستودع، ولا ترفع ملف `amana-release.jks`. يجب استخدام **نفس keystore** لكل الإصدارات المنشورة؛ فقدانه يمنع تحديث النسخ المثبتة بالمفتاح القديم.

`UPDATE_RELEASE_TOKEN` اختياري: سير العمل يمنح `GITHUB_TOKEN` صلاحية نشر الإصدار ويستخدمه تلقائيًا عند غياب السر. إذا أنشأت Token مخصصًا، قيده بهذا المستودع فقط ولا تضعه داخل التطبيق. يجب أن تكون GitHub Releases متاحة للتنزيل العام لأن التطبيق يفحص الإصدار من دون تسجيل دخول GitHub.

## 4. إصدار التطبيق وتحديثه

سير العمل موجود في [`android-release.yml`](.github/workflows/android-release.yml). بعد حفظ الأسرار ونشر الموقع على HTTPS:

1. من PowerShell أنشئ وادفع tag جديدًا، مع زيادة رقم الإصدار في كل مرة:

   ```powershell
   git tag v1.0.1
   git push origin v1.0.1
   ```

2. افتح تبويب **Actions** في GitHub وتابع سير **Android release** حتى يكتمل.
3. عند إعداد أسرار التوقيع كاملةً، ينشر السير APK موقّعًا كـGitHub Release. إذا لم يكن keystore مضبوطًا، يرفع APK تجريبيًا كـArtifact فقط؛ لا يصلح هذا الملف كتحديث لنسخة إصدار سابقة.
4. افحص صفحة GitHub Release وتأكد من وجود APK، ثم جرّب التثبيت والتحديث على جهاز Android. قد يطلب Android السماح بتثبيت تطبيقات من مصدر Amana؛ التثبيت يتطلب موافقة المستخدم ولا يتم بصمت.

يمكن أيضًا تشغيل سير العمل يدويًا من **Actions → Android release → Run workflow** وإدخال إصدار فريد. لا تعِد استخدام tag سبق نشره. رقم البناء `versionCode` يُنشأ من رقم تشغيل GitHub Actions.

يحتوي تطبيق Android على عنوان الموقع وقت البناء عبر `AMANA_APP_URL`، لذلك غيّر هذا السر وأعد بناء APK إذا تغيّر عنوان الموقع. التطبيق يعتمد على اتصال الموقع المنشور؛ ليس تطبيقًا مستقلًا يعمل بالكامل دون إنترنت.

## 5. التحقق بعد النشر

- افتح الموقع من النطاق النهائي وتأكد من أن HTTPS فعّال.
- اختبر تسجيل الدخول و`/api/health`، وتأكد أن البيانات تبقى بعد إعادة النشر.
- تأكد من أن عامل الطباعة المستقل يعمل إذا كنت تستخدم طوابير PDF/ZIP.
- نزّل APK من GitHub Release وثبّته، ثم انشر إصدارًا أحدث للتحقق من ظهور التحديث داخل التطبيق.
- لا تعتبر نجاح بناء Next.js أو APK إثباتًا لاختبار قاعدة الإنتاج أو أداء الاستخدام الوطني؛ اختبر التكامل الفعلي ومراقبة الأخطاء قبل الاعتماد التشغيلي.

## مراجع

- [توثيق EdgeOne Makers لتطبيقات Next.js](https://pages.edgeone.ai/document/framework-nextjs)
- [مستودع أمانة على GitHub](https://github.com/abdoprogrammer2011/amana)
- [ملف سير إصدار Android](.github/workflows/android-release.yml)
