import { getBridge } from './bridge.ts';

let initialized = false;
let modalOpen = false;
let closeTimer: number | null = null;

function getLang(): 'tr' | 'en' {
  const bLang = getBridge()?.getState().lang;
  if (bLang === 'en' || bLang === 'tr') return bLang;
  try {
    const raw = localStorage.getItem('inonu_tip_schedule_v1_state');
    if (raw && raw.includes('"lang":"en"')) return 'en';
  } catch {
    // ignore
  }
  return 'tr';
}

function buildKvkkContentHtml(isEn: boolean): string {
  if (isEn) {
    return `
      <div class="space-y-4 text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
        <div class="ios-pill-control rounded-2xl p-3.5 space-y-1.5">
          <p class="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Personal Data Protection Disclosure Notice (Law No. 6698 – KVKK), Privacy Policy &amp; Terms of Use</p>
          <p class="text-[11.5px] text-slate-600 dark:text-slate-300">
            This comprehensive Information Notice, Privacy Policy, and Terms of Use has been prepared in accordance with Article 10 of the Turkish Personal Data Protection Law No. 6698 ("KVKK"), the Communiqué on Principles and Procedures to be Followed in Fulfilling the Obligation to Inform, and Law No. 5651 on Regulation of Publications on the Internet. It transparently defines how personal data is processed, stored, secured, and deleted on this platform, alongside the legal boundaries of platform operation and user responsibilities.
          </p>
        </div>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 1 – LEGAL NATURE, NON-COMMERCIAL STATUS &amp; NON-AFFILIATION</h4>
          <p>
            This digital web application ("İnönü Medicine Term I Schedule Platform") is an independent, non-commercial, volunteer-run academic utility created by student volunteers and class representatives solely to help Term I medical students view schedules, exam countdowns, cafeteria menus, study rooms, live polls, and shared study materials more conveniently.
          </p>
          <p>
            This platform is <strong>not</strong> an official portal, software, or information system of İnönü University, the Faculty of Medicine, the Dean's Office, OBİS, İNÜZEM, or any public institution. There is no official institutional partnership or automated data exchange with official university databases. All data processing activities are carried out strictly within the operational scope of this independent student utility.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 2 – CATEGORIES OF PERSONAL DATA PROCESSED</h4>
          <p>Depending on whether you browse as a guest or authenticate as a student and which features you voluntarily activate, the following categories of personal data may be processed:</p>
          <ul class="list-disc pl-4 space-y-1.5 text-slate-600 dark:text-slate-300">
            <li><strong>Identity &amp; Authentication Data:</strong> Your 11-digit student number is converted locally on your device into a one-way cryptographic digest (SHA-256 hash) prior to verification. Matched directory entries contain full name, program track (TR/EN), masked identifier (last 4 digits only), and platform role (student, assistant representative, program administrator, or main administrator). Short-lived HMAC-SHA256 signed session tokens are kept strictly in runtime memory and expire automatically.</li>
            <li><strong>Academic &amp; Interface Preference Data:</strong> Selected PSP/MBU and Laboratory (LAB) groups, personal lesson notes stored locally, exam score calculator entries, theme/color palette, dark/light appearance, PDF viewing mode, and language preferences.</li>
            <li><strong>Push Notification (Web Push) Subscription Data:</strong> Only if you explicitly grant browser/device notification permission: your browser push endpoint hash, end-to-end encryption keys (<code>p256dh</code> and <code>auth</code>), selected notification categories (announcements, cancellations, overrides, polls), program/MBU/LAB targeting metadata, authenticated name/last-4 digits (if signed in), and a generic device/browser label (e.g., iPhone App / Android Chrome). You may revoke notification consent at any time via in-app Settings or browser controls.</li>
            <li><strong>Community, Polling &amp; Interactive Module Data:</strong> Live poll votes (including updates/retractions), cafeteria meal star ratings and feedback tags, Study Rooms session metadata (display name, group badge, room code/name, study subject, Pomodoro timer state, and active status), campus study-spot occupancy reports, and messages submitted through the Anonymous Representative Feedback channel associated with a pseudonymous sender key.</li>
            <li><strong>Transaction Security, Anti-Abuse &amp; Technical Log Data:</strong> Browser/OS family string, a randomly generated browser-local device identifier, online presence heartbeats and last-seen timestamps, failed login attempt counts and cooldown windows, suspicious access alerts, administrative audit trail records, and network IP address processed solely to protect system availability and prevent unauthorized access or abuse.</li>
            <li><strong>Offline Browser Cache Data:</strong> Course PDF files and schedule snapshots cached strictly inside your own device's browser storage for offline access.</li>
          </ul>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 3 – PURPOSES OF PERSONAL DATA PROCESSING</h4>
          <p>In strict adherence to Article 4 of Law No. 6698 (lawfulness, accuracy, purpose limitation, and data minimization), personal data is processed exclusively to:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li>Verify Term I student status and personalize TR/EN schedules, MBU/LAB group highlights, exam calendars, and course announcements;</li>
            <li>Enforce server-side access controls on student-only features and protected PDF resources via short-lived signed session tokens;</li>
            <li>Deliver opt-in push notifications for urgent class cancellations, room/time changes, announcements, live polls, or targeted messages;</li>
            <li>Operate collaborative Study Rooms, aggregate anonymous poll/cafeteria statistics, and route representative replies to student feedback;</li>
            <li>Ensure cybersecurity, prevent brute-force attacks, bot scraping, or spam, enforce temporary access restrictions when terms are violated, and maintain administrative audit logs;</li>
            <li>Provide reliable offline PWA access and automatic application updates.</li>
          </ul>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 4 – COLLECTION METHODS, LEGAL GROUNDS &amp; SPECIAL CATEGORIES OF DATA</h4>
          <p>Data is collected electronically via automated or partially automated means when you visit the site, sign in, enable notifications, vote, submit forms, or use interactive tools, relying on Article 5 of KVKK:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li><strong>KVKK Art. 5(2)(e):</strong> Necessity for establishing, exercising, or protecting a right (authentication, session security, and dispute/audit records);</li>
            <li><strong>KVKK Art. 5(2)(f):</strong> Legitimate interests of platform security and stability without harming fundamental rights (rate limiting, anti-abuse, presence monitoring);</li>
            <li><strong>KVKK Art. 5(2)(ç):</strong> Compliance with statutory obligations upon valid requests by legally authorized judicial or public authorities;</li>
            <li><strong>KVKK Art. 5(1) – Explicit Consent:</strong> Voluntary activation of Web Push notifications and optional participation in Study Rooms, live polls, cafeteria ratings, and feedback modules.</li>
          </ul>
          <p>
            The platform does <strong>not</strong> request or process special categories of personal data under Article 6 of KVKK (health data, biometric data, religion, political opinions, criminal history, etc.). Users must not enter sensitive personal data of themselves or third parties into any free-text input field.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 5 – PUSH NOTIFICATIONS &amp; DEVICE PERMISSIONS</h4>
          <p>
            Web Push notifications are strictly opt-in. Enabling notifications transmits an encrypted browser push endpoint to the platform server so administrators can send class updates. Push payloads are encrypted in transit using RFC 8291 (<code>aes128gcm</code>) and authenticated via ES256 VAPID keys. You can customize notification categories or completely unsubscribe at any time from in-app <strong>Settings → Push Notifications</strong>, which immediately deletes your subscription from the server.
          </p>
          <p>
            The platform <strong>never</strong> requests or collects GPS location, camera, microphone, contacts, SMS, call logs, or photo gallery access. Solely for cybersecurity, anti-abuse, and unauthorized-access prevention, approximate IP-derived network/city metadata and an anonymous technical device signature may be processed.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 6 – ACADEMIC ACCURACY DISCLAIMER &amp; LIMITATION OF LIABILITY</h4>
          <p>
            All course schedules, lecture hall/amphitheater assignments, exam dates, score calculations, cafeteria menus, and announcements presented on this platform are compiled for informational convenience only. <strong>Official announcements published by the İnönü University Faculty of Medicine Dean's Office, OBİS, and İNÜZEM always take precedence.</strong>
          </p>
          <p>
            Platform volunteers and administrators make reasonable efforts to keep information current, yet cannot guarantee uninterrupted availability or absolute accuracy. Neither the developers nor class representatives may be held legally or financially liable for missed classes, exam scheduling errors, attendance issues, grade miscalculations, notification delivery delays caused by device/OS battery restrictions, or any direct or indirect damages arising from reliance on platform content.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 7 – COURSE MATERIALS (PDF) &amp; INTELLECTUAL PROPERTY RIGHTS</h4>
          <p>
            Course notes, slides, and PDF documents shared through the platform are provided exclusively for personal educational and exam preparation purposes of enrolled Term I students. Commercial use, redistribution, or unauthorized public sharing is prohibited. If any faculty member, author, or rights holder believes a hosted file infringes copyright or should be removed, submitting a removal request via the class representative or feedback channel will result in prompt takedown in good faith.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 8 – USER-GENERATED CONTENT &amp; PROHIBITED CONDUCT (LAW NO. 5651)</h4>
          <p>
            Users bear sole legal and criminal responsibility for any text, display name, room title, or feedback message they submit. Defamation, harassment, hate speech, threats, impersonation, spam, unauthorized sharing of third-party personal data (phone numbers, T.C. ID numbers, private addresses), or unlawful content is strictly prohibited. Administrators reserve the right to remove violating content without prior notice, restrict offending devices/accounts, and preserve or disclose mandatory technical logs to competent judicial authorities where required by Turkish law.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 9 – DATA TRANSFERS &amp; CLOUD INFRASTRUCTURE</h4>
          <p>
            Personal data is <strong>never</strong> sold, rented, or shared with third-party advertisers, data brokers, or cross-site trackers. Application state, PDF archives, push subscriptions, and security logs are transmitted over HTTPS/TLS and hosted on Cloudflare's cloud infrastructure (Workers &amp; R2 Object Storage), while static frontend delivery is served via GitHub Pages / Cloudflare edge networks, strictly for technical operation and DDoS/bot security under Articles 8 and 9 of KVKK. Disclosures to third parties occur only when legally mandated by competent judicial or public authorities.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 10 – COOKIES, LOCAL STORAGE &amp; OFFLINE CACHE</h4>
          <p>
            No third-party marketing or behavioral tracking cookies are used. Browser storage (<code>localStorage</code>, <code>sessionStorage</code>, and Service Worker <code>Cache Storage</code>) is used strictly for functional continuity (theme, group selection, login persistence, anti-duplicate voting, and offline PDF reading). Users may clear cached PDFs in app Settings or delete all site storage anytime through browser settings.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 11 – RETENTION PERIODS, ERASURE &amp; ANONYMIZATION</h4>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li><strong>Signed Session Tokens:</strong> Held in memory only; expire automatically within 2–4 hours or upon closing/logging out.</li>
            <li><strong>Live Presence &amp; Study Rooms:</strong> Study rooms automatically expire after 48 hours of inactivity. Presence and security session logs are retained for up to 45 days for guest devices and up to 120 days for authenticated student devices for abuse prevention and analytics, then automatically purged.</li>
            <li><strong>Push Subscriptions:</strong> Retained only while active; deleted immediately upon unsubscribing or automatically pruned when a push service reports an expired endpoint (HTTP 404/410).</li>
            <li><strong>Temporary Restrictions &amp; Security Logs:</strong> Retained for the duration of the restriction or the active academic term for security accountability, then purged or irreversibly anonymized.</li>
            <li><strong>Academic Term Roster &amp; Community Data:</strong> Retained solely for the relevant academic term and erased, destroyed, or anonymized once the purpose ceases pursuant to Article 7 of KVKK.</li>
          </ul>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 12 – TECHNICAL &amp; ADMINISTRATIVE SECURITY MEASURES</h4>
          <p>
            Pursuant to Article 12 of KVKK, the platform applies layered safeguards: client-side SHA-256 hashing of student IDs, mandatory HTTPS/TLS transport encryption, HMAC-SHA256 signed server sessions, strict CORS origin restrictions, role-based server authorization separating students, assistants, program admins, and main admins, AES-256-GCM encryption at rest for server push signing keys, rate-limiting/brute-force protection, and protected internal storage keys blocked from direct public HTTP access.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 13 – DATA SUBJECT RIGHTS UNDER ARTICLE 11 OF KVKK</h4>
          <p>Under Article 11 of Law No. 6698, you have the right to apply to platform administrators to:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li>Learn whether your personal data is processed and request information regarding such processing;</li>
            <li>Learn the purpose of processing and whether data is used in accordance with its purpose;</li>
            <li>Know the domestic or foreign third parties to whom personal data is transferred;</li>
            <li>Request rectification of incomplete or inaccurate data and notification of third parties;</li>
            <li>Request erasure, destruction, or anonymization under Article 7 of KVKK;</li>
            <li>Object to adverse outcomes resulting exclusively from automated processing;</li>
            <li>Claim remedies under law if you suffer damage due to unlawful processing.</li>
          </ul>
          <p>
            Applications may be submitted via the in-app <strong>Anonymous Feedback</strong> channel or directly through Term I class representatives and will be resolved free of charge within thirty (30) days at the latest.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 14 – EFFECTIVE DATE, AMENDMENTS &amp; ACCEPTANCE</h4>
          <p>
            This policy takes effect upon publication and may be updated as platform features or statutory rules evolve. Continuing to use the platform, signing in with your student number, or enabling optional features confirms that you have read, understood, and accepted this KVKK Disclosure Notice, Privacy Policy, and Terms of Use under Turkish law.
          </p>
        </section>
      </div>
    `;
  }

  return `
    <div class="space-y-4 text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
      <div class="ios-pill-control rounded-2xl p-3.5 space-y-1.5">
        <p class="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">6698 Sayılı Kişisel Verilerin Korunması Kanunu (KVKK) Aydınlatma Metni, Gizlilik Politikası ve Kullanım Koşulları</p>
        <p class="text-[11.5px] text-slate-600 dark:text-slate-300">
          İşbu kapsamlı Aydınlatma Metni, Gizlilik Politikası ve Kullanım Koşulları; 6698 sayılı Kişisel Verilerin Korunması Kanunu'nun ("KVKK") 10. maddesi, <em>Aydınlatma Yükümlülüğünün Yerine Getirilmesinde Uyulacak Usul ve Esaslar Hakkında Tebliğ</em> ve 5651 sayılı <em>İnternet Ortamında Yapılan Yayınların Düzenlenmesi Hakkında Kanun</em> hükümleri çerçevesinde; platformu ziyaret eden, öğrenci girişi yapan veya etkileşimli modülleri kullanan tüm kişilerin kişisel verilerinin işlenmesi, korunması, saklanması, imhası ile platformun hukuki sınırlarını ve kullanıcı sorumluluklarını şeffaf biçimde bildirmek amacıyla hazırlanmıştır.
        </p>
      </div>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 1 – PLATFORMUN HUKUKİ NİTELİĞİ, TİCARİ OLMAYAN STATÜSÜ VE KURUMSAL BAĞIMSIZLIK</h4>
        <p>
          İşbu dijital web uygulaması ("İnönü Tıp Dönem I Ders Programı Platformu"); İnönü Üniversitesi Tıp Fakültesi Dönem I öğrencilerinin ders programı, sınav takvimi, kurul/final puan hesaplama, yemekhane menüsü, ders PDF materyalleri, çalışma odaları, anketler ve duyurulara daha hızlı ve düzenli erişebilmesi amacıyla gönüllü öğrenciler ve sınıf temsilciliği inisiyatifiyle geliştirilmiş, tamamen <strong>ticari amaç gütmeyen, ücretsiz ve gayriresmi</strong> bir yardımcı öğrenci platformudur.
        </p>
        <p>
          Platform; İnönü Üniversitesi, Tıp Fakültesi Dekanlığı, Öğrenci İşleri Daire Başkanlığı, OBİS, İNÜZEM veya herhangi bir kamu kurumunun resmi bilgi yönetim sistemi <strong>değildir</strong>. Resmi üniversite sistemleriyle doğrudan ya da otomatik bir veri bağlantısı bulunmamaktadır. Platform üzerinde yer alan kurum ve fakülte adları yalnızca bilgilendirme ve akademik bağlamı tanımlama amacıyla kullanılmakta olup resmi temsil veya kurumsal onay anlamı taşımaz.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 2 – İŞLENEN KİŞİSEL VERİ KATEGORİLERİ</h4>
        <p>Platformu misafir veya oturum açmış öğrenci sıfatıyla kullanmanıza ve gönüllü olarak etkinleştirdiğiniz modüllere göre aşağıdaki kişisel veri kategorileri işlenebilmektedir:</p>
        <ul class="list-disc pl-4 space-y-1.5 text-slate-600 dark:text-slate-300">
          <li><strong>Kimlik ve Öğrenci Doğrulama Verileri:</strong> 11 haneli öğrenci numaranız, doğrulama aşamasında cihazınız üzerinde tek yönlü kriptografik özetleme (SHA-256 hash) işlemine tabi tutulur. Doğrulanan kullanıcılar için ad-soyad, öğrenim programı (TR/EN), maskelenmiş numara bilgisi (son 4 hane) ve platform içi yetki düzeyi (öğrenci, yardımcı temsilci, program yöneticisi, ana yönetici) işlenir. Sunucu doğrulaması için üretilen kısa ömürlü imzalı oturum belirteçleri (HMAC-SHA256) yalnızca geçici bellek (RAM) üzerinde tutulur.</li>
          <li><strong>Akademik Tercih ve Kişiselleştirme Verileri:</strong> MBÜ ve Laboratuvar (LAB) grup seçimleriniz, cihazınızda saklanan ders bazlı kişisel notlarınız, kurul/final not hesaplama girişleriniz, arayüz renk paleti, açık/koyu tema, PDF görüntüleme modu ve dil tercihleriniz.</li>
          <li><strong>Anlık Bildirim (Web Push) Abonelik Verileri:</strong> Yalnızca cihazınızda açıkça bildirim izni vermeniz halinde; tarayıcı bildirim uç noktası özeti, uçtan uca şifreleme anahtarları (<code>p256dh</code> ve <code>auth</code>), seçtiğiniz bildirim kategorileri (duyurular, ders iptalleri, saat/amfi değişiklikleri, canlı anketler), program/MBÜ/LAB hedefleme bilgisi, oturum açıksa ad-soyad ve son 4 hane bilgisi ile genel cihaz/tarayıcı etiketi (örn. iPhone Uygulama, Android Chrome). Bu izin tamamen isteğe bağlıdır.</li>
          <li><strong>Topluluk, Oylama ve Etkileşim Verileri:</strong> Canlı anket oylarınız (oy güncelleme ve geri alma dahil), yemekhane menü puanları ve değerlendirme etiketleri, Çalışma Odaları oturum bilgileri (görünen ad, grup bilgisi, oda adı/kodu, çalışılan ders konusu, Pomodoro odaklanma durumu ve oda içi çevrimiçi bilgisi), kampüs mekan yoğunluk bildirimleri ile <em>Temsilciye Anonim İlet</em> modülü üzerinden gönderici anahtarına bağlı olarak ilettiğiniz talep ve öneriler.</li>
          <li><strong>İşlem Güvenliği, Kötüye Kullanım Önleme ve Teknik Kayıtlar:</strong> Tarayıcı/cihaz ailesi ve işletim sistemi bilgisi, tarayıcıda rastgele oluşturulan cihaz tanımlayıcısı, çevrimiçi etkinlik ve son görülme zaman damgaları, hatalı giriş sayaçları ve bekleme kayıtları, şüpheli erişim uyarıları, yönetici işlem denetim kayıtları (audit log) ile sistem güvenliği ve kötüye kullanımın önlenmesi amacıyla işlenen bağlantı IP adresi bilgisi.</li>
          <li><strong>Çevrimdışı Önbellek Verileri:</strong> İnternetsiz ortamda görüntüleme amacıyla yalnızca kendi cihazınızın tarayıcı hafızasında tutulan ders PDF'leri ve program önbellek kopyaları.</li>
        </ul>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 3 – KİŞİSEL VERİLERİN İŞLENME AMAÇLARI</h4>
        <p>Kişisel verileriniz, KVKK'nın 4. maddesinde düzenlenen <em>hukuka ve dürüstlük kurallarına uygunluk, doğruluk, belirli/açık/meşru amaçla sınırlılık ve ölçülülük</em> ilkeleri doğrultusunda yalnızca şu amaçlarla işlenir:</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li>Dönem I öğrenci statüsünün doğrulanması ve kişiye özgü TR/EN ders programı, MBÜ/LAB grup vurgulaması ile sınav takviminin sunulması,</li>
          <li>"Sadece öğrenciler" kilidi bulunan modüllere ve korumalı ders PDF'lerine sunucu tarafında imzalı oturum doğrulamasıyla güvenli erişim sağlanması,</li>
          <li>Açık rıza ile bildirimleri açan kullanıcılara ders iptali, saat/amfi değişikliği, duyuru, canlı anket veya gerekli hallerde kişiye özel bilgilendirme iletilmesi,</li>
          <li>Çalışma odalarının anlık işletilmesi, anket ve yemekhane değerlendirmelerinin toplu istatistikler halinde sunulması ve öğrenci geri bildirimlerine temsilci yanıtı verilmesi,</li>
          <li>Bilgi güvenliğinin sağlanması, kaba kuvvet (brute-force), spam, bot veya yetkisiz erişim girişimlerinin engellenmesi, kural ihlali halinde geçici erişim kısıtlaması uygulanması ve yönetici işlemlerinin denetlenebilirliği,</li>
          <li>Çevrimdışı PWA erişiminin ve otomatik sürüm güncellemelerinin sorunsuz yürütülmesi.</li>
        </ul>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 4 – TOPLAMA YÖNTEMİ, HUKUKİ SEBEPLER VE ÖZEL NİTELİKLİ VERİLER</h4>
        <p>Kişisel verileriniz; platformu ziyaret etmeniz, öğrenci numaranızla giriş yapmanız, bildirim izni vermeniz, oy kullanmanız veya form göndermeniz sırasında elektronik ortamda otomatik veya kısmen otomatik yollarla toplanmakta ve KVKK'nın 5. maddesindeki aşağıdaki hukuki sebeplere dayandırılmaktadır:</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li><strong>KVKK m. 5/2-e:</strong> <em>"Bir hakkın tesisi, kullanılması veya korunması için veri işlemenin zorunlu olması"</em> (öğrenci doğrulaması, imzalı oturum güvenliği ve olası uyuşmazlıklarda işlem güvenliği kayıtlarının muhafazası),</li>
          <li><strong>KVKK m. 5/2-f:</strong> <em>"İlgili kişinin temel hak ve özgürlüklerine zarar vermemek kaydıyla, veri sorumlusunun meşru menfaatleri için veri işlenmesinin zorunlu olması"</em> (sistem kararlılığı, hatalı giriş sınırlaması, şüpheli erişim engelleme ve temel erişim istatistikleri),</li>
          <li><strong>KVKK m. 5/2-ç:</strong> <em>"Hukuki yükümlülüğün yerine getirilmesi için zorunlu olması"</em> (yetkili yargı ve kamu mercilerinin kanundan doğan bağlayıcı taleplerinin karşılanması),</li>
          <li><strong>KVKK m. 5/1 – Açık Rıza:</strong> Anlık bildirim (Web Push) aboneliğinin etkinleştirilmesi ile Çalışma Odaları, canlı anketler, yemekhane puanlama ve temsilciye geri bildirim gibi isteğe bağlı etkileşimli özelliklerin kullanımı.</li>
        </ul>
        <p>
          Platform, KVKK'nın 6. maddesinde sayılan <strong>özel nitelikli kişisel verileri</strong> (sağlık verisi, biyometrik/genetik veri, dini/felsefi inanç, siyasi düşünce, ceza mahkûmiyeti vb.) talep etmez ve kasten işlemez. Kullanıcıların serbest metin alanlarına kendilerine veya üçüncü kişilere ait özel nitelikli kişisel veri ya da hassas bilgi girmemeleri kendi sorumluluklarındadır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 5 – ANLIK BİLDİRİMLER (WEB PUSH) VE CİHAZ İZİNLERİ</h4>
        <p>
          Anlık bildirim özelliği tamamen isteğe bağlıdır ve yalnızca kullanıcının açık onayı ile devreye girer. Bildirim içerikleri RFC 8291 (<code>aes128gcm</code>) standardıyla uçtan uca şifrelenerek ve ES256 VAPID imzasıyla cihazınıza ulaştırılır. Kullanıcı dilediği zaman uygulama içi <strong>Ayarlar → Anlık Bildirimler</strong> bölümünden kategorileri özelleştirebilir veya tek dokunuşla aboneliği tamamen kapatabilir; kapatma işlemi abonelik kaydını sunucudan derhal siler.
        </p>
        <p>
          Platform; GPS konum bilgisi, kamera, mikrofon, telefon rehberi, SMS, arama kaydı veya fotoğraf galerisine <strong>kesinlikle erişmez ve izin istemez</strong>. Yalnızca siber güvenlik, yetkisiz erişim tespiti ve kötüye kullanım önleme amacıyla ağ (IP) tabanlı yaklaşık şehir/ağ bilgisi ve anonim teknik cihaz imzası işlenebilir.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 6 – AKADEMİK BİLGİ DOĞRULUĞU VE SORUMLULUK REDDİ</h4>
        <p>
          Platformda yayımlanan ders saatleri, amfi/laboratuvar konumları, kurul/final sınav tarihleri, puan hesaplama sonuçları, yemekhane menüleri ve duyurular yalnızca bilgilendirme ve planlama kolaylığı amacı taşır. <strong>Her koşulda İnönü Üniversitesi Tıp Fakültesi Dekanlığı, OBİS ve İNÜZEM üzerinden yayımlanan resmi duyuru ve belgeler esastır.</strong>
        </p>
        <p>
          Platform geliştiricileri ve sınıf temsilcileri içerikleri güncel tutmak için makul özeni göstermekle birlikte; ani fakülte değişiklikleri, yazım/aktarım hataları, internet kesintileri, cihaz pil tasarrufu kaynaklı bildirim gecikmeleri veya teknik aksaklıklar nedeniyle doğabilecek ders/sınav kaçırma, not hesaplama farklılığı yahut doğrudan/dolaylı hiçbir maddi veya manevi zarardan hukuken sorumlu tutulamaz.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 7 – DERS MATERYALLERİ (PDF) VE FİKRİ MÜLKİYET HAKLARI</h4>
        <p>
          Platform üzerinden paylaşılan ders notları, sunumlar ve PDF dokümanları yalnızca Dönem I öğrencilerinin bireysel eğitim ve ders çalışma ihtiyaçları içindir. Materyallerin ticari amaçla kullanılması, kopyalanması veya yetkisiz biçimde kamuya açık mecralarda dağıtılması yasaktır. Herhangi bir öğretim üyesi, yazar veya hak sahibi, platformda yer alan bir içeriğin telif hakkını ihlal ettiğini veya kaldırılması gerektiğini bildirdiğinde (temsilcilik veya geri bildirim kanalı aracılığıyla), ilgili materyal iyi niyet çerçevesinde <strong>derhal yayından kaldırılır</strong>.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 8 – KULLANICI İÇERİKLERİ VE HUKUKA AYKIRI KULLANIM YASAĞI (5651 SAYILI KANUN)</h4>
        <p>
          Çalışma odası adları, görünen kullanıcı adları, anonim temsilci iletileri ve değerlendirme alanlarına girilen tüm içeriklerden doğrudan ilgili kullanıcı hukuken ve cezai olarak sorumludur. Hakaret, tehdit, nefret söylemi, kişilik haklarına saldırı, kimliğe bürünme, spam veya üçüncü kişilere ait kişisel verilerin (T.C. kimlik numarası, telefon, adres, fotoğraf vb.) izinsiz paylaşımı kesinlikle yasaktır. Platform yöneticileri kural ihlali tespit edilen içerikleri ön bildirim olmaksızın kaldırma, ilgili cihaz/hesabın erişimini kısıtlama ve kanunen yetkili adli makamların talebi halinde zorunlu teknik kayıtları paylaşma hakkını saklı tutar.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 9 – KİŞİSEL VERİLERİN AKTARILMASI VE BULUT ALTYAPISI</h4>
        <p>
          Kişisel verileriniz; reklam, pazarlama, veri ticareti veya üçüncü taraf davranışsal takip amacıyla hiçbir gerçek veya tüzel kişiye <strong>satılmaz, kiralanmaz ve aktarılmaz</strong>.
        </p>
        <p>
          Uygulamanın kesintisiz çalışması, içerik dağıtımı, bulut senkronizasyonu ve siber saldırı (DDoS/bot) koruması amacıyla yalnızca teknik zorunluluk kapsamındaki veriler HTTPS/TLS şifrelemesi altında Cloudflare bulut altyapısında (Workers ve R2 Nesne Depolama) barındırılmakta; statik ön yüz dosyaları GitHub Pages / kenar sunucuları üzerinden sunulmaktadır. Bu teknik altyapı kullanımı KVKK'nın 8. ve 9. maddelerindeki güvenceler çerçevesinde yürütülür. Yasal zorunluluklar dışında üçüncü kişilere aktarım yapılmaz.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 10 – ÇEREZLER, YEREL DEPOLAMA VE ÇEVRİMDIŞI ÖNBELLEK</h4>
        <p>
          Platformda üçüncü taraf reklam veya izleme çerezi kullanılmaz. Tarayıcı içi yerel depolama alanları (<code>localStorage</code>, <code>sessionStorage</code> ve Service Worker <code>Cache Storage</code>) yalnızca tema/grup tercihlerini hatırlamak, oturum sürekliliğini korumak, mükerrer oylamayı önlemek ve indirilen ders PDF'lerini çevrimdışı erişime hazır tutmak için cihazınızda saklanır. Dilediğiniz zaman uygulama içi <strong>Ayarlar</strong> menüsünden PDF önbelleğini temizleyebilir veya tarayıcı ayarlarından tüm site verilerini kalıcı olarak silebilirsiniz.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 11 – SAKLAMA SÜRELERİ, SİLME, YOK ETME VE ANONİMLEŞTİRME</h4>
        <p>KVKK'nın 7. maddesi ve ilgili Yönetmelik uyarınca veriler yalnızca amaçla orantılı süreler boyunca saklanır:</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li><strong>İmzalı Oturum Belirteçleri:</strong> Yalnızca geçici bellekte tutulur; 2–4 saat içinde veya çıkış yapıldığında kendiliğinden geçersiz olur.</li>
          <li><strong>Çevrimiçi Durum ve Çalışma Odaları:</strong> Çalışma odaları 48 saat hareketsizlik sonrası otomatik silinir. Oturum ve güvenlik kayıtları kötüye kullanım önleme ve istatistik amacıyla misafir cihazlar için en fazla 45 gün, giriş yapmış öğrenci cihazları için en fazla 120 gün saklanır ve süre sonunda otomatik temizlenir.</li>
          <li><strong>Anlık Bildirim Abonelikleri:</strong> Kullanıcı bildirimi kapattığında veya tarayıcı abonelik anahtarı geçersizleştiğinde (HTTP 404/410) sunucudan otomatik silinir.</li>
          <li><strong>Güvenlik Kayıtları ve Süreli Kısıtlamalar:</strong> Kısıtlama süresi veya ilgili akademik dönem boyunca güvenlik denetimi amacıyla muhafaza edilir, ardından silinir ya da anonimleştirilir.</li>
          <li><strong>Akademik Dönem Kayıtları:</strong> İlgili eğitim-öğretim dönemi ve işleme amacı sona erdiğinde veriler silinir, yok edilir veya geri döndürülemeyecek şekilde anonim hale getirilir.</li>
        </ul>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 12 – VERİ GÜVENLİĞİNE İLİŞKİN TEKNİK VE İDARİ TEDBİRLER</h4>
        <p>
          KVKK'nın 12. maddesi kapsamında hukuka aykırı erişimi ve veri ihlallerini önlemek amacıyla; öğrenci numaralarının istemci tarafında tek yönlü SHA-256 özetiyle doğrulanması, zorunlu HTTPS/TLS şifreli iletim, HMAC-SHA256 imzalı sunucu oturumları, alan adı bazlı CORS erişim kısıtlaması, öğrenci/yardımcı/program yöneticisi/ana yönetici arasında sunucu düzeyinde rol bazlı yetki ayrımı, sunucu bildirim anahtarlarının AES-256-GCM ile şifreli saklanması, kaba kuvvet (rate-limit) koruması ve dahili veritabanı dosyalarının dış HTTP erişimine tamamen kapatılması dâhil çok katmanlı teknik ve idari tedbirler uygulanmaktadır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 13 – İLGİLİ KİŞİNİN KVKK MADDE 11 KAPSAMINDAKİ HAKLARI VE BAŞVURU</h4>
        <p>6698 sayılı Kanun'un 11. maddesi uyarınca platform yöneticilerine başvurarak kendinizle ilgili olarak;</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li><strong>a)</strong> Kişisel verilerinizin işlenip işlenmediğini öğrenme,</li>
          <li><strong>b)</strong> Kişisel verileriniz işlenmişse buna ilişkin bilgi talep etme,</li>
          <li><strong>c)</strong> Kişisel verilerinizin işlenme amacını ve bunların amacına uygun kullanılıp kullanılmadığını öğrenme,</li>
          <li><strong>ç)</strong> Yurt içinde veya yurt dışında kişisel verilerinizin aktarıldığı üçüncü kişileri bilme,</li>
          <li><strong>d)</strong> Kişisel verilerinizin eksik veya yanlış işlenmiş olması hâlinde bunların düzeltilmesini isteme ve bu kapsamda yapılan işlemin verilerin aktarıldığı üçüncü kişilere bildirilmesini talep etme,</li>
          <li><strong>e)</strong> KVKK'nın 7. maddesinde öngörülen şartlar çerçevesinde kişisel verilerinizin silinmesini, yok edilmesini veya anonimleştirilmesini isteme,</li>
          <li><strong>f)</strong> İşlenen verilerin münhasıran otomatik sistemler vasıtasıyla analiz edilmesi suretiyle aleyhinize bir sonucun ortaya çıkmasına itiraz etme,</li>
          <li><strong>g)</strong> Kişisel verilerinizin kanuna aykırı olarak işlenmesi sebebiyle zarara uğramanız hâlinde zararın giderilmesini talep etme</li>
        </ul>
        <p>
          haklarına sahipsiniz. Taleplerinizi uygulama içi <strong>Temsilciye Anonim İlet</strong> alanı veya Dönem I sınıf temsilciliği aracılığıyla iletebilirsiniz. Başvurularınız niteliğine göre en kısa sürede ve en geç <strong>otuz (30) gün</strong> içinde ücretsiz olarak sonuçlandırılır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 14 – YÜRÜRLÜK, DEĞİŞİKLİKLER, KABUL BEYANI VE UYUŞMAZLIKLAR</h4>
        <p>
          İşbu KVKK Aydınlatma Metni, Gizlilik Politikası ve Kullanım Koşulları platformda yayımlandığı tarihte yürürlüğe girer. Mevzuat değişiklikleri veya yeni platform özellikleri doğrultusunda metin güncellenebilir; en güncel sürüm her zaman giriş ekranı, Ayarlar menüsü ve Bilgi/Sınav sekmesi üzerinden erişime açıktır. Platformu kullanmaya devam etmeniz, öğrenci numaranız ile giriş yapmanız veya isteğe bağlı modülleri etkinleştirmeniz; işbu metni okuduğunuzu, anladığınızı ve Türkiye Cumhuriyeti kanunları çerçevesinde belirtilen kapsam, amaç, sorumluluk sınırları ve hukuki sebepleri kabul ettiğinizi beyan ettiğiniz anlamına gelir.
        </p>
      </section>
    </div>
  `;
}

export function initKvkkModal(): void {
  if (initialized) return;
  initialized = true;

  const overlay = document.createElement('div');
  overlay.id = 'kvkkModal';
  overlay.className = 'fixed inset-0 z-[96] hidden bg-black/40 backdrop-blur-md ios-safe-modal px-3 min-[360px]:px-4 py-3 min-[360px]:py-4 flex items-center justify-center';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="kvkkModalCard" class="ios-glass rounded-3xl max-w-lg w-full max-h-[86dvh] flex flex-col overflow-hidden shadow-2xl transform scale-95 transition-transform duration-200" role="dialog" aria-modal="true" aria-labelledby="kvkkModalTitle">
      <div class="px-4 sm:px-5 py-3.5 border-b border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-indigo shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="kvkkModalTitle" class="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white leading-tight truncate">KVKK Aydınlatma Metni &amp; Gizlilik</h3>
            <p id="kvkkModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">6698 Sayılı Kanun Kapsamında Bilgilendirme</p>
          </div>
        </div>
        <button id="btnCloseKvkkModal" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
      </div>
      <div id="kvkkModalBody" class="px-4 sm:px-5 py-4 overflow-y-auto flex-1 overscroll-contain"></div>
      <div class="px-4 sm:px-5 py-3 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-end shrink-0">
        <button id="btnKvkkAcknowledge" type="button" class="ios-press vibrant-cta-btn px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-semibold">Okudum, Kapat</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const card = document.getElementById('kvkkModalCard')!;
  const titleEl = document.getElementById('kvkkModalTitle')!;
  const subEl = document.getElementById('kvkkModalSub')!;
  const bodyEl = document.getElementById('kvkkModalBody')!;
  const closeBtn = document.getElementById('btnCloseKvkkModal')!;
  const ackBtn = document.getElementById('btnKvkkAcknowledge')!;

  const syncCopy = () => {
    const isEn = getLang() === 'en';
    titleEl.textContent = isEn ? 'KVKK Notice & Privacy Policy' : 'KVKK Aydınlatma Metni & Gizlilik';
    subEl.textContent = isEn
      ? 'Information Notice under Law No. 6698'
      : '6698 Sayılı Kanun Kapsamında Bilgilendirme';
    ackBtn.textContent = isEn ? 'I Understand, Close' : 'Okudum, Kapat';
    bodyEl.innerHTML = buildKvkkContentHtml(isEn);

    const prefix = document.getElementById('authKvkkPrefix');
    const linkBtn = document.getElementById('btnOpenKvkkFromAuth');
    const suffix = document.getElementById('authKvkkSuffix');
    if (prefix) prefix.textContent = isEn ? 'By signing in, you agree to the ' : 'Giriş yaparak ';
    if (linkBtn) {
      linkBtn.textContent = isEn
        ? 'KVKK Notice & Privacy Policy'
        : 'KVKK Aydınlatma Metni ve Gizlilik Politikası';
    }
    if (suffix) suffix.textContent = isEn ? '.' : "'nı kabul etmiş sayılırsınız.";

    const settingsTitle = document.getElementById('lblSettingsKvkkTitle');
    const settingsDesc = document.getElementById('lblSettingsKvkkDesc');
    const settingsBtn = document.getElementById('btnOpenKvkkFromSettings');
    if (settingsTitle) settingsTitle.textContent = isEn ? 'KVKK & Privacy Policy' : 'KVKK ve Gizlilik Politikası';
    if (settingsDesc) {
      settingsDesc.textContent = isEn
        ? 'Personal data notice and privacy permissions'
        : 'Kişisel veri aydınlatma metni ve gizlilik izinleri';
    }
    if (settingsBtn) settingsBtn.textContent = isEn ? 'Read' : 'Oku';

    const infoLabel = document.getElementById('btnOpenKvkkFromInfoLabel');
    if (infoLabel) {
      infoLabel.textContent = isEn
        ? 'KVKK Notice & Privacy Policy'
        : 'KVKK Aydınlatma Metni ve Gizlilik Politikası';
    }
  };

  const open = () => {
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    syncCopy();
    bodyEl.scrollTop = 0;
    modalOpen = true;
    overlay.classList.remove('hidden', 'modal-backdrop-out', 'opacity-0');
    overlay.classList.add('modal-backdrop-in');
    card.classList.remove('modal-card-out', 'scale-95');
    card.classList.add('modal-card-in');
    overlay.setAttribute('aria-hidden', 'false');
    getBridge()?.triggerHaptic('light');
    getBridge()?.syncModalScrollLock();
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('modal-backdrop-in');
    overlay.classList.add('modal-backdrop-out');
    card.classList.remove('modal-card-in');
    card.classList.add('modal-card-out');
    overlay.setAttribute('aria-hidden', 'true');
    if (closeTimer !== null) window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => {
      closeTimer = null;
      if (!modalOpen) {
        overlay.classList.add('hidden');
        overlay.classList.remove('modal-backdrop-out');
        card.classList.remove('modal-card-out');
        getBridge()?.syncModalScrollLock();
      }
    }, 210);
  };

  closeBtn.addEventListener('click', close);
  ackBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalOpen) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      close();
    }
  }, true);

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest('#btnOpenKvkkFromAuth') ||
      target.closest('#btnOpenKvkkFromSettings') ||
      target.closest('#btnOpenKvkkFromInfo')
    ) {
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  });

  syncCopy();
  window.addEventListener('inonu-ui-sync', syncCopy);
  window.addEventListener('inonu-bridge-ready', syncCopy);
}
