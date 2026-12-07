# نتائج الاختبارات وإعادة التشغيل التاريخية

خط الأساس هو `aaa094cb030c2763d9c9e73e185325745244eee3`. حالة نجاح CI المنقولة تخص التشغيل الموثق في 6 ديسمبر 2026. الفحص المحلي التأسيسي في 7 ديسمبر 2026.

| التحقق | النتيجة الملاحظة | المصدر |
|---|---|---|
| حزمة الخلفية على CI | 110 ناجحة، 0 فاشلة | [مهمة الاختبارات](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691824850/job/146215843293) |
| حزمة Chromium على CI | 10 ناجحة، 0 فاشلة | [مهمة المتصفح](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691824850/job/146215843078) |
| حزمة اختبار أرقام على CI | 39 ناجحة، 0 فاشلة. هذه حزمة فرعية متداخلة مع اختبارات الخلفية | [مهمة الاختبار الرجعي](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691824958/job/146215843871) |
| `npm test` المحلي على main المعزول | 16 من 18 ملفاً اجتازت التشغيل على Node 24. تعذّر تحميل `opportunity-api.test.js` و`server.integration.test.js` مع `ERR_MODULE_NOT_FOUND: express` بعد تعطل `npm ci` عند الاتصال بسجل npm. الأعداد المحلية هنا ملفات اختبار | تشغيل هذه المرحلة |
| إعادة إنتاج تعارض معرّف أرقام | رفض المصدر المرشح برقم `3`، وقبل نظيره برقم `1` عند تثبيت بقية الحقول. هذا فحص عقد تكامل بمحاكيات محلية | [مبدّل المصادر](https://github.com/alameerpost-bit/Saudi--trading--agent/blob/aaa094cb030c2763d9c9e73e185325745244eee3/src/saudi/provider-arbitration.js#L42) |
| فحص أرقام المباشر لتاسي | توقف عند عدم توفر سر Sandbox في التشغيل، قبل أي طلب | [المهمة](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47686006879/job/146197552700) |

## التقييمات البحثية الخاصة

| السيناريو | الحالة المثبتة |
|---|---|
| المحفظة الأساسية والبديلة | نجح تشغيل كل مجموعة وأُصدر ملخص مشفّر. [الأولى](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47687451648) · [الثانية](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47687863607) |
| مقارنة الاستراتيجيات | نجحت خطوة تقييم المجموعة الأولى، وتعطلت خطوة انتظار بعدها. نجح تشغيل الثانية منفصلاً. [الأولى](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47689336986/job/146207977613) · [الثانية](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47689465425) |
| إضافات الفرز والميزانية | نجح تشغيل المجموعتين. [الأولى](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47690150990) · [الثانية](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47690304018) |
| المهارات التكميلية | نجح تشغيل مجموعتين مستقلتين من خمسة أسهم. فشلت خطوة التشغيل الموحّد لعشرة أسهم، وسببها التفصيلي غير متاح في السجل العلني. [الأولى](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691723407) · [الثانية](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691824958) · [الموحّد](https://github.com/alameerpost-bit/Saudi--trading--agent/actions/runs/47691601797/job/146215137206) |

هذه حالات تشغيل، والعائد والأرقام الناتجة من بيانات أرقام الخاصة غير متاحة من الملخصات المشفّرة. العينات مشتركة زمنياً ولا تُعامل كتجربتين مستقلتين خارج العينة.

## Smart Exit Engine في نسخة العمل

التشغيل المحلي السابق سجّل 40 اختباراً ناجحاً، منها تفعيل الوقف من الجلسة التالية والخروج عند فجوة افتتاح. المقارنة على أسعار مولّدة أعطت صافي 1.92٪ لكلا الخيارين في الاختبار المستقل، وصفر خروج بالوقف المتحرك. التقييم الخاص السابق في CI يخص `main` قبل Smart Exit. حالة الأداء الحقيقي في Smart Exit وSaudi Alpha Hybrid هي «غير مقاس». السجل السابق متاح في مساحة العمل باسم `saudi-backtest-test-log.md`.

## تحقق فرع إصلاح أرقام والاستيراد المحلي · 7 ديسمبر 2026

| التحقق | نتيجة الفرع |
|---|---|
| `npm ci` بالملف المقفل | نجح تثبيت 71 حزمة، بما فيها Express، عبر صلاحية الشبكة للبيئة. |
| مجموعة `npm test` مع مخرجات TAP | 108 ناجحة، 0 فاشلة. شُغّلت حالات HTTP عبر loopback. تشمل اختبارات الانحدار للمحرك والمحفظة وإعادة التشغيل، وتغطية طلبات Sandbox وProduction الوهمية وقبول `3` ورفض المعرّف المخالف. |
| Chromium Headless وPlaywright 1.56.1 | 10 ناجحة، 0 فاشلة. |
| `python3 -m unittest discover -s tests -p test_import_saudi_history.py -v` | 3 ناجحة، 0 فاشلة. تشمل صيغ CSV المدعومة، تقرير المطابقة، رفض الصفوف غير الصالحة، وعدم استبدال لقطة موجودة. |
| استيراد ملفي Yahoo وTASI المسمّيين | المحاولة توقفت عند غياب المدخلات، ولم تُنشأ لقطة للبيانات الفعلية. |

استُخدمت بدائل استجابة محلية وملفات اختبار صغيرة في اختبارات البرمجيات. بقيت نتائج أداء Smart Exit وSaudi Alpha Hybrid معلّقة على البيانات الأصلية. [أمر الاستيراد وموضع الملفات](DATA_MANIFEST.md#حزمة-yahoo-وتاسي-المرشحة--7-ديسمبر-2026)
