// What changed in each version: shown in Settings → Updates, and used as the text of the release on GitHub
// (scripts/release-notes.mjs). Add an entry here before releasing a new version. Keep it short and plain.
window.WHATS_NEW = {
  '2.2.0': {
    en: [
      'Two new themes: Sky blue and Dark blue',
      'Profiles: up to 5, each with its own tasks, notes, calendar marks, picture and theme. What you had is in the first one',
      'Choose whether a profile also gets reminders from the others',
      'An optional PIN for each profile. It keeps the profile from being opened in the app; it does not encrypt your file',
      'Export and import work on the profile you are in',
      'Fixed: Import now waits for your answer before replacing anything',
    ],
    ar: [
      'مظهران جديدان: الأزرق السماوي والأزرق الداكن',
      'ملفات شخصية: حتى 5، لكل منها مهامه وملاحظاته وعلامات تقويمه وصورته ومظهره. وما كان لديك صار في الملف الأول',
      'اختر هل يستقبل الملف الشخصي تذكيرات الملفات الأخرى أيضًا',
      'رمز سري اختياري لكل ملف شخصي: يمنع فتحه داخل التطبيق، لكنه لا يشفّر ملف البيانات',
      'التصدير والاستيراد يخصّان الملف الشخصي الحالي',
      'إصلاح: الاستيراد ينتظر موافقتك قبل استبدال أي شيء',
    ],
  },
  '2.1.0': {
    en: [
      'Themes: White, Grey, Dark grey, Near black, Black, Purple and Soft pink, or follow Windows',
      'Eight new notification sounds',
      'More reminder times. 1 day before, 2 hours before and at the deadline are on to begin with',
      'The default deadline time is now 9:00 AM',
      'Tasks due together arrive as one notification with one sound',
      'Windows no longer adds its own sound to the reminder',
      'New “Start minimized” option, in Settings and in the tray menu',
      'A ✕ button to close Settings',
      'A second installer for PCs without internet',
    ],
    ar: [
      'مظاهر: أبيض ورمادي ورمادي داكن وشبه أسود وأسود وبنفسجي ووردي فاتح، أو حسب ويندوز',
      'ثماني نغمات تنبيه جديدة',
      'أوقات تذكير أكثر، والمفعّل في البداية: قبل يوم، وقبل ساعتين، وعند الموعد النهائي',
      'وقت الموعد النهائي الافتراضي أصبح 9:00 صباحًا',
      'المهام المستحقة معًا تصل في إشعار واحد وبصوت واحد',
      'لم يعد ويندوز يضيف صوته إلى صوت التذكير',
      'خيار جديد «البدء مصغّرًا» في الإعدادات وفي قائمة الأيقونة',
      'زر ✕ لإغلاق الإعدادات',
      'مُثبِّت ثانٍ للأجهزة التي لا يتوفر فيها إنترنت',
    ],
  },
};
