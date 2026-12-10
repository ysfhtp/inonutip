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
          <p class="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Personal Data Protection Disclosure Notice (Law No. 6698 – KVKK) &amp; Privacy Policy</p>
          <p class="text-[11.5px] text-slate-600 dark:text-slate-300">
            This Information Notice and Privacy Policy has been prepared pursuant to Article 10 of the Turkish Personal Data Protection Law No. 6698 ("KVKK") and the Communiqué on Principles and Procedures to be Followed in Fulfilling the Obligation to Inform, to transparently set forth the legal framework governing the collection, processing, retention, security, and deletion of personal data of users visiting or signing in to this platform.
          </p>
        </div>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 1 – PURPOSE, SCOPE &amp; LEGAL NATURE OF THE PLATFORM</h4>
          <p>
            This digital application ("İnönü Medicine Term I Schedule Platform") is a non-commercial, unofficial academic planning and student utility platform operated by student volunteers and class representatives to facilitate access to Term I course schedules, exam calendars, cafeteria menus, study groups, and course materials.
          </p>
          <p>
            This platform is <strong>not</strong> an official information management system of İnönü University or the Faculty of Medicine (including OBİS, İNÜZEM, or institutional email/ERP systems) and maintains no automated institutional data transfer with official university servers. All data processing activities described herein are conducted strictly within the operational boundaries of this platform by its designated student administrators.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 2 – CATEGORIES OF PERSONAL DATA PROCESSED</h4>
          <p>Depending on guest or authenticated usage and the specific modules accessed, the following categories of personal data may be processed:</p>
          <ul class="list-disc pl-4 space-y-1.5 text-slate-600 dark:text-slate-300">
            <li><strong>Identity &amp; Authentication Data:</strong> Your 11-digit student identification number is processed locally on your device through a one-way cryptographic hash function (SHA-256) prior to verification. Matched roster records include full name, academic track (TR/EN), masked identifier (last 4 digits), and platform role/permission status (student, assistant representative, program administrator, or main administrator).</li>
            <li><strong>Academic &amp; Personalization Data:</strong> Selected PSP/MBU and Laboratory (LAB) groups, personal lesson annotations/notes, exam score calculator inputs, interface theme/color palette preferences, dark/light appearance settings, PDF viewing behavior, and language preferences.</li>
            <li><strong>Community, Voting &amp; Interactive Module Data:</strong> Live poll votes (including vote updates and retractions), cafeteria meal star ratings and qualitative tags, Study Rooms session metadata (display name, group label, room name/code, selected study topic, Pomodoro/focus duration, and online room status), campus study-spot occupancy reports, and messages submitted via the Anonymous Representative Feedback module associated with a pseudonymous sender key.</li>
            <li><strong>Transaction Security, Session &amp; Technical Log Data:</strong> Browser/device family and operating system string, a randomly generated browser-local device identifier, active presence heartbeat timestamps, last-seen timestamps, failed sign-in attempt counts and cooldown logs, suspicious login alerts, administrative audit trail records, and network IP address data processed strictly for system security and abuse mitigation.</li>
            <li><strong>Offline Storage &amp; Cache Data:</strong> Course PDF files cached in your browser for offline viewing and locally cached schedule snapshots stored strictly inside your own device's browser storage.</li>
          </ul>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 3 – PURPOSES OF PROCESSING PERSONAL DATA</h4>
          <p>Personal data is processed in accordance with the principles of lawfulness, fairness, accuracy, purpose limitation, proportionality, and data minimization set out in Article 4 of Law No. 6698, solely for the following purposes:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li>Verifying Term I student eligibility and automatically configuring personalized TR/EN course schedules, exam timetables, and MBU/LAB group highlights;</li>
            <li>Synchronizing group preferences and enabling cross-device access to restricted modules (PDF downloads, PDF Archive, Live Polls, Cafeteria Ratings, Study Rooms, and Anonymous Representative Feedback);</li>
            <li>Operating real-time collaborative study rooms, displaying live class averages for polls and cafeteria menus, and delivering representative responses to anonymous student inquiries;</li>
            <li>Maintaining information security, detecting and blocking brute-force or unauthorized authentication attempts, enforcing temporary account or device restrictions in cases of misuse, and preserving audit logs for administrative accountability;</li>
            <li>Ensuring uninterrupted offline access to course documents and improving interface responsiveness.</li>
          </ul>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 4 – COLLECTION METHODS, LEGAL GROUNDS &amp; SPECIAL CATEGORIES OF DATA</h4>
          <p>
            Personal data is collected electronically through automated or partially automated means when you visit the website, authenticate with your student number, submit forms, cast votes, or participate in interactive modules.
          </p>
          <p>Processing relies on the following legal grounds under Article 5 of Law No. 6698:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li><strong>Article 5(2)(e):</strong> Necessity for the establishment, exercise, or protection of a right (student access verification, dispute resolution, and security log preservation);</li>
            <li><strong>Article 5(2)(f):</strong> Necessity for the legitimate interests of platform operation and information security, provided that fundamental rights and freedoms of the data subject are not harmed (presence tracking, rate limiting, and misuse prevention);</li>
            <li><strong>Article 5(2)(ç):</strong> Fulfillment of applicable legal obligations where required by competent authorities;</li>
            <li><strong>Article 5(1):</strong> Explicit consent with respect to voluntary participation in interactive community features (Study Rooms, polls, cafeteria ratings, and feedback submissions).</li>
          </ul>
          <p>
            The platform does <strong>not</strong> intentionally request or collect special categories of personal data within the meaning of Article 6 of KVKK (such as health data, biometric data, religious/philosophical beliefs, or criminal records). Users are expressly advised not to include sensitive personal data belonging to themselves or third parties within free-text fields (such as anonymous feedback messages, study room names, or personal notes).
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 5 – DATA TRANSFER &amp; CLOUD INFRASTRUCTURE</h4>
          <p>
            Personal data is <strong>never</strong> sold, rented, licensed, or disclosed to third parties for commercial marketing, behavioral advertising, or cross-site tracking.
          </p>
          <p>
            To provide low-latency synchronization, file storage, and DDoS/bot protection, application state records, PDF materials, and security logs are transmitted via encrypted HTTPS/TLS channels and hosted on Cloudflare's cloud infrastructure (Workers &amp; R2 Object Storage) in accordance with Articles 8 and 9 of KVKK. Personal data may additionally be disclosed strictly to legally authorized public institutions or judicial authorities solely upon receipt of a valid, binding legal request.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 6 – LOCAL STORAGE, CACHE &amp; DEVICE PERMISSIONS</h4>
          <p>
            The platform does not employ third-party advertising cookies. Browser-local storage mechanisms (<code>localStorage</code>, <code>sessionStorage</code>, and Service Worker <code>Cache Storage</code>) are utilized exclusively to remember theme/group settings, maintain login session continuity, prevent duplicate voting, and cache downloaded course PDFs for offline reading.
          </p>
          <p>
            The platform does <strong>not</strong> request or collect GPS geolocation, camera, microphone, contact list, SMS, or motion/gyroscope sensor data. Users retain full control over locally stored data and may clear offline PDF caches via in-app Settings or erase all site data at any time through browser privacy controls.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 7 – RETENTION PERIOD, ERASURE &amp; ANONYMIZATION</h4>
          <p>
            In accordance with Article 7 of Law No. 6698 and the Regulation on Erasure, Destruction, or Anonymization of Personal Data, personal data is retained only for as long as necessary to fulfill the academic term functionality and security purposes specified herein. Ephemeral presence and study-room activity records expire automatically upon inactivity; temporary restriction records lapse upon their defined expiration timestamp. When the underlying academic period or legitimate processing purpose ceases to exist, personal data is deleted, destroyed, or irreversibly anonymized.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 8 – TECHNICAL &amp; ADMINISTRATIVE SECURITY MEASURES</h4>
          <p>
            Pursuant to Article 12 of KVKK, reasonable technical and administrative safeguards are implemented to prevent unlawful processing and unauthorized access, including: client-side SHA-256 one-way hashing of student IDs, mandatory HTTPS/TLS encryption in transit, role-based access control separating student, assistant, program admin, and super-admin privileges, progressive brute-force cooldown throttling, suspicious-access monitoring, and server-side secret separation.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 9 – DATA SUBJECT RIGHTS UNDER ARTICLE 11 OF KVKK</h4>
          <p>Pursuant to Article 11 of Law No. 6698, every data subject has the right to apply to the platform administrators to:</p>
          <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li>Learn whether their personal data is being processed;</li>
            <li>Request information if their personal data has been processed;</li>
            <li>Learn the purpose of processing and whether data is used in accordance with its intended purpose;</li>
            <li>Know the domestic or foreign third parties to whom personal data is transferred;</li>
            <li>Request rectification of incomplete or inaccurately processed personal data and notification of such rectification to relevant third parties;</li>
            <li>Request erasure or destruction of personal data under the conditions stipulated in Article 7 of KVKK;</li>
            <li>Object to the emergence of an adverse consequence arising exclusively from automated analysis of processed data;</li>
            <li>Claim remedies in accordance with applicable law in the event of damage caused by unlawful processing.</li>
          </ul>
          <p>
            Requests regarding these rights may be submitted via the in-app <strong>Anonymous Feedback</strong> channel or directly through the class representative and will be evaluated and concluded free of charge within thirty (30) days at the latest in accordance with the Communiqué on Principles and Procedures for Application to the Data Controller.
          </p>
        </section>

        <section class="space-y-1.5">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">ARTICLE 10 – EFFECTIVE DATE, AMENDMENTS &amp; ACKNOWLEDGMENT</h4>
          <p>
            This Information Notice and Privacy Policy takes effect on the date it is published on the platform and may be updated whenever required by statutory amendments or functional changes. By authenticating and signing in to the platform, you declare that you have read, understood, and accepted this KVKK Information Notice and Privacy Policy within the scope set forth above.
          </p>
        </section>
      </div>
    `;
  }

  return `
    <div class="space-y-4 text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
      <div class="ios-pill-control rounded-2xl p-3.5 space-y-1.5">
        <p class="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">6698 Sayılı Kişisel Verilerin Korunması Kanunu (KVKK) Aydınlatma Metni ve Gizlilik Politikası</p>
        <p class="text-[11.5px] text-slate-600 dark:text-slate-300">
          İşbu Aydınlatma Metni ve Gizlilik Politikası, 6698 sayılı Kişisel Verilerin Korunması Kanunu'nun ("KVKK" veya "Kanun") 10. maddesi ile <em>Aydınlatma Yükümlülüğünün Yerine Getirilmesinde Uyulacak Usul ve Esaslar Hakkında Tebliğ</em> hükümleri çerçevesinde; platformu ziyaret eden ve öğrenci girişi yapan kullanıcıların kişisel verilerinin işlenmesine, saklanmasına, korunmasına, aktarılmasına ve gizlilik izinlerine ilişkin usul ve esasları şeffaf biçimde bildirmek amacıyla düzenlenmiştir.
        </p>
      </div>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 1 – AMAÇ, KAPSAM VE PLATFORMUN HUKUKİ NİTELİĞİ</h4>
        <p>
          İşbu dijital uygulama ("İnönü Tıp Dönem I Ders Programı Platformu"), İnönü Üniversitesi Tıp Fakültesi Dönem I öğrencilerinin ders programı, sınav takvimi, kurul not hesaplama, yemekhane menüsü, ders materyalleri ve çalışma gruplarına erişimini kolaylaştırmak amacıyla öğrenci topluluğu ve sınıf temsilciliği desteğiyle geliştirilmiş, ticari amaç gütmeyen, gayriresmi bir yardımcı platformdur.
        </p>
        <p>
          Platform, İnönü Üniversitesi veya Tıp Fakültesi'nin resmi bilgi yönetim sistemi (OBİS, İNÜZEM, kurumsal e-posta veya resmi öğrenci işleri veri tabanı) <strong>değildir</strong> ve resmi üniversite sistemleriyle doğrudan ya da otomatik bir veri entegrasyonu bulunmamaktadır. İşbu metin kapsamında gerçekleştirilen tüm kişisel veri işleme faaliyetleri, yalnızca platformun işleyişi ve güvenliğiyle sınırlı olarak platform yöneticileri tarafından yürütülmektedir.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 2 – İŞLENEN KİŞİSEL VERİ KATEGORİLERİ</h4>
        <p>Platformu misafir veya oturum açmış öğrenci sıfatıyla kullanmanız ve tercih ettiğiniz modüllere göre aşağıda belirtilen kişisel veri kategorileri işlenebilmektedir:</p>
        <ul class="list-disc pl-4 space-y-1.5 text-slate-600 dark:text-slate-300">
          <li><strong>Kimlik ve Öğrenci Doğrulama Verileri:</strong> 11 haneli öğrenci numaranız, doğrulama aşamasında cihazınız üzerinde tek yönlü kriptografik özetleme (SHA-256 hash) işlemine tabi tutularak eşleştirilir. Doğrulanan kullanıcılar bakımından ad-soyad, öğrenim programı (TR/EN), maskelenmiş numara bilgisi (son 4 hane) ve platform içi yetki/rol düzeyi (öğrenci, yardımcı temsilci, program yöneticisi veya ana yönetici) işlenir.</li>
          <li><strong>Akademik Tercih ve Kişiselleştirme Verileri:</strong> MBÜ ve Laboratuvar (LAB) grup seçimleriniz, ders bazlı kişisel notlarınız, kurul/final puan hesaplayıcısına girdiğiniz değerler, arayüz tema/renk paleti seçiminiz, açık/koyu görünüm tercihiniz, PDF açma davranışı ve dil ayarlarınız.</li>
          <li><strong>Topluluk, Oylama ve Etkileşim Verileri:</strong> Canlı anketlerde kullandığınız oylar (oy güncelleme ve geri alma işlemleri dahil), yemekhane menü puanlarınız ve değerlendirme etiketleriniz, Çalışma Odaları katılım verileriniz (görünen ad, grup bilgisi, oda adı/kodu, çalışılan ders konusu, odaklanma/Pomodoro süresi ve oda içi çevrimiçi durum), kampüs mekan yoğunluk bildirimleriniz ile <em>Temsilciye Anonim İlet</em> modülü üzerinden gönderici anahtarına bağlı olarak ilettiğiniz talep ve öneri metinleri.</li>
          <li><strong>İşlem Güvenliği, Oturum ve Teknik Kayıt (Log) Verileri:</strong> Oturum sürekliliğinin sağlanması, kaba kuvvet (brute-force) saldırılarının önlenmesi, şüpheli erişimlerin tespiti ve kötüye kullanımın engellenmesi amacıyla tarayıcı/cihaz türü, işletim sistemi bilgisi, tarayıcıda rastgele oluşturulan cihaz tanımlayıcısı, çevrimiçi etkinlik ve son görülme zaman damgaları, hatalı giriş sayaçları, yönetici işlem denetim kayıtları ve bağlantı IP adresi bilgileri.</li>
          <li><strong>Çevrimdışı Önbellek ve Yerel Depolama Verileri:</strong> İnternet bağlantısı olmadan ders dokümanlarına erişebilmeniz için cihazınızın tarayıcı belleğinde saklanan PDF önbelleği ve program verisi kopyaları.</li>
        </ul>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 3 – KİŞİSEL VERİLERİN İŞLENME AMAÇLARI</h4>
        <p>Kişisel verileriniz, 6698 sayılı Kanun'un 4. maddesinde düzenlenen <em>hukuka ve dürüstlük kurallarına uygun olma, doğru ve gerektiğinde güncel olma, belirli, açık ve meşru amaçlar için işlenme, işlendikleri amaçla bağlantılı, sınırlı ve ölçülü olma</em> ilkelerine riayet edilerek aşağıdaki amaçlarla işlenmektedir:</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li>Öğrenci statüsünün doğrulanması ve kullanıcının kendi TR/EN müfredatı ile MBÜ/LAB gruplarına özgü ders, sınav ve duyuru akışının sunulması,</li>
          <li>Hesap ve grup tercihlerinin cihazlar arasında senkronize edilmesi; giriş kilidi bulunan modüllere (PDF indirme, PDF Arşivi, Canlı Anketler, Yemekhane Puanlama, Çalışma Odaları ve Temsilciye Anonim İlet) yetkili erişimin sağlanması,</li>
          <li>Çalışma odalarının eş zamanlı işletilmesi, anket ve yemekhane istatistiklerinin anonim toplu ortalamalar halinde gösterilmesi ve öğrenci geri bildirimlerine temsilci yanıtlarının ulaştırılması,</li>
          <li>Bilgi güvenliği süreçlerinin yürütülmesi, yetkisiz erişim ve otomatik deneme girişimlerinin durdurulması, kural ihlali veya kötüye kullanım halinde geçici hesap/cihaz kısıtlaması uygulanması ve yönetici işlemlerinin denetlenebilirliğinin sağlanması,</li>
          <li>Uygulama performansının artırılması ve çevrimdışı ders PDF'lerinin kullanıcı cihazında kesintisiz görüntülenebilmesi.</li>
        </ul>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 4 – TOPLAMA YÖNTEMİ, HUKUKİ SEBEPLER VE ÖZEL NİTELİKLİ VERİLER</h4>
        <p>
          Kişisel verileriniz; platforma erişim sağlamanız, öğrenci numaranızla giriş yapmanız, form doldurmanız, oy kullanmanız veya etkileşimli modülleri kullanmanız esnasında elektronik ortamda otomatik ya da kısmen otomatik yollarla toplanmaktadır.
        </p>
        <p>Söz konusu veriler, 6698 sayılı KVKK'nın 5. maddesi kapsamında aşağıdaki hukuki sebeplere dayanılarak işlenmektedir:</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li><strong>KVKK m. 5/2-e:</strong> <em>"Bir hakkın tesisi, kullanılması veya korunması için veri işlemenin zorunlu olması"</em> (öğrenci erişim doğrulaması, hesap güvenliği ve olası uyuşmazlıklarda işlem güvenliği kayıtlarının muhafazası),</li>
          <li><strong>KVKK m. 5/2-f:</strong> <em>"İlgili kişinin temel hak ve özgürlüklerine zarar vermemek kaydıyla, veri sorumlusunun meşru menfaatleri için veri işlenmesinin zorunlu olması"</em> (sistem kararlılığı, hatalı giriş koruması, şüpheli erişim engelleme ve temel analitik),</li>
          <li><strong>KVKK m. 5/2-ç:</strong> <em>"Veri sorumlusunun hukuki yükümlülüğünü yerine getirebilmesi için zorunlu olması"</em> (yetkili makamların kanundan doğan taleplerinin karşılanması),</li>
          <li><strong>KVKK m. 5/1:</strong> <em>"Açık rıza"</em> (Çalışma Odaları, canlı anketler, yemekhane puanlama ve temsilciye geri bildirim gibi isteğe bağlı topluluk özelliklerine katılım).</li>
        </ul>
        <p>
          Platform, KVKK'nın 6. maddesinde sayılan <strong>özel nitelikli kişisel verileri</strong> (sağlık bilgileri, biyometrik veri, dini/felsefi inanç, siyasi düşünce, ceza mahkûmiyeti vb.) kasten talep etmez ve işlemez. Kullanıcıların serbest metin alanlarına (anonim temsilci iletileri, oda adları, ders notları vb.) kendilerine veya üçüncü kişilere ait özel nitelikli kişisel veri girmemeleri önemle hatırlatılır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 5 – KİŞİSEL VERİLERİN AKTARILMASI VE BULUT ALTYAPISI</h4>
        <p>
          Kişisel verileriniz; reklam, ticari pazarlama, veri ticareti veya üçüncü taraf profilleme amacıyla gerçek veya tüzel kişilere <strong>kesinlikle satılmaz, kiralanmaz ve aktarılmaz</strong>.
        </p>
        <p>
          Uygulamanın kesintisiz çalışması, içerik dağıtımı, bulut senkronizasyonu ve siber saldırı (DDoS/bot) koruması amacıyla yalnızca teknik gereklilik kapsamındaki kayıtlar HTTPS/TLS şifrelemesi altında Cloudflare bulut altyapısı (Workers ve R2 Nesne Depolama) üzerinde barındırılmakta olup bu aktarım 6698 sayılı Kanun'un 8. ve 9. maddelerindeki güvenceler çerçevesinde yürütülmektedir. Bunun dışında kişisel verileriniz, yalnızca mevzuat gereği yetkili kılınmış kamu kurum ve kuruluşları ile yargı mercilerinin usulüne uygun ve bağlayıcı talebi halinde yasal sınırlar dahilinde paylaşılabilir.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 6 – YEREL DEPOLAMA, ÖNBELLEK VE CİHAZ İZİNLERİ (GİZLİLİK İZİNLERİ)</h4>
        <p>
          Platformda üçüncü taraf reklam veya takip çerezleri kullanılmamaktadır. Tarayıcı içi yerel depolama alanları (<code>localStorage</code>, <code>sessionStorage</code> ve Service Worker <code>Cache Storage</code>) yalnızca tema ve grup tercihlerinizi hatırlamak, oturum devamlılığını sağlamak, mükerrer oylamayı önlemek ve indirilen ders PDF'lerini çevrimdışı erişime hazır tutmak amacıyla cihazınızda saklanır.
        </p>
        <p>
          Platform; GPS konum bilgisi, kamera, mikrofon, rehber, SMS veya hareket/jiroskop sensörü verilerini <strong>talep etmez ve toplamaz</strong>. Cihazınızda tutulan yerel önbellek ve tercih verileri tamamen kendi kontrolünüzdedir; dilediğiniz zaman uygulama içi <strong>Ayarlar</strong> menüsünden PDF önbelleğini temizleyebilir veya tarayıcı gizlilik ayarlarından tüm site verilerini kalıcı olarak silebilirsiniz.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 7 – SAKLAMA SÜRESİ, SİLME, YOK ETME VE ANONİMLEŞTİRME</h4>
        <p>
          Kişisel verileriniz, KVKK'nın 7. maddesi ile <em>Kişisel Verilerin Silinmesi, Yok Edilmesi veya Anonim Hale Getirilmesi Hakkında Yönetmelik</em> uyarınca yalnızca ilgili akademik dönemin gerektirdiği ve güvenlik amaçlarının zorunlu kıldığı süre boyunca muhafaza edilir. Anlık çevrimiçi durum ve çalışma odası oturum kayıtları etkinlik sona erdiğinde otomatik olarak güncellenir veya düşer; süreli erişim kısıtlamaları belirlenen bitiş tarihinde kendiliğinden sona erer. İşleme amacının ortadan kalkması halinde ilgili kişisel veriler silinir, yok edilir veya geri döndürülemeyecek şekilde anonim hale getirilir.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 8 – VERİ GÜVENLİĞİNE İLİŞKİN TEKNİK VE İDARİ TEDBİRLER</h4>
        <p>
          6698 sayılı Kanun'un 12. maddesi uyarınca kişisel verilerin hukuka aykırı olarak işlenmesini ve erişilmesini önlemek ile muhafazasını sağlamak amacıyla; öğrenci numaralarının istemci tarafında tek yönlü SHA-256 özetiyle doğrulanması, uçtan uca HTTPS/TLS şifreli veri iletimi, öğrenci/yardımcı/program yöneticisi/ana yönetici arasında rol bazlı yetkilendirme ayrımı, hatalı girişlerde kademeli bekleme (rate-limit) koruması, şüpheli erişim tespiti ve yönetici gizli anahtar koruması dâhil olmak üzere uygun teknik ve idari tedbirler uygulanmaktadır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 9 – İLGİLİ KİŞİNİN KVKK MADDE 11 KAPSAMINDAKİ HAKLARI VE BAŞVURU</h4>
        <p>6698 sayılı Kanun'un 11. maddesi uyarınca platform yöneticilerine başvurarak kendinizle ilgili olarak;</p>
        <ul class="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
          <li><strong>a)</strong> Kişisel verilerinizin işlenip işlenmediğini öğrenme,</li>
          <li><strong>b)</strong> Kişisel verileriniz işlenmişse buna ilişkin bilgi talep etme,</li>
          <li><strong>c)</strong> Kişisel verilerinizin işlenme amacını ve bunların amacına uygun kullanılıp kullanılmadığını öğrenme,</li>
          <li><strong>ç)</strong> Yurt içinde veya yurt dışında kişisel verilerinizin aktarıldığı üçüncü kişileri bilme,</li>
          <li><strong>d)</strong> Kişisel verilerinizin eksik veya yanlış işlenmiş olması hâlinde bunların düzeltilmesini isteme ve bu kapsamda yapılan işlemin verilerin aktarıldığı üçüncü kişilere bildirilmesini talep etme,</li>
          <li><strong>e)</strong> KVKK'nın 7. maddesinde öngörülen şartlar çerçevesinde kişisel verilerinizin silinmesini veya yok edilmesini isteme,</li>
          <li><strong>f)</strong> İşlenen verilerin münhasıran otomatik sistemler vasıtasıyla analiz edilmesi suretiyle aleyhinize bir sonucun ortaya çıkmasına itiraz etme,</li>
          <li><strong>g)</strong> Kişisel verilerinizin kanuna aykırı olarak işlenmesi sebebiyle zarara uğramanız hâlinde zararın giderilmesini talep etme</li>
        </ul>
        <p>
          haklarına sahipsiniz. Bu haklarınıza ilişkin taleplerinizi, <em>Veri Sorumlusuna Başvuru Usul ve Esasları Hakkında Tebliğ</em> çerçevesinde uygulama içi <strong>Temsilciye Anonim İlet</strong> alanı veya sınıf temsilciliği aracılığıyla iletebilirsiniz. Başvurularınız niteliğine göre en kısa sürede ve en geç <strong>otuz (30) gün</strong> içinde ücretsiz olarak sonuçlandırılır.
        </p>
      </section>

      <section class="space-y-1.5">
        <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">MADDE 10 – YÜRÜRLÜK, GÜNCELLEME VE KABUL BEYANI</h4>
        <p>
          İşbu KVKK Aydınlatma Metni ve Gizlilik Politikası, platformda yayımlandığı tarihte yürürlüğe girer. Mevzuat değişiklikleri veya platform özelliklerindeki güncellemeler doğrultusunda metinde değişiklik yapılabilir; güncel metin her zaman giriş ekranı, Ayarlar menüsü ve Sınav sekmesi altından erişime açıktır. Platforma öğrenci numaranız ile giriş yapmanız, işbu Aydınlatma Metni ve Gizlilik Politikası'nı okuduğunuzu, anladığınızı ve kişisel verilerinizin belirtilen kapsam, amaç ve hukuki sebepler çerçevesinde işlenmesini kabul ettiğinizi beyan ettiğiniz anlamına gelir.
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
  overlay.className = 'fixed inset-0 z-[90] hidden bg-black/50 backdrop-blur-md ios-safe-modal px-3 min-[360px]:px-4 py-3 min-[360px]:py-4 flex items-center justify-center opacity-0 transition-opacity duration-200';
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
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    void overlay.offsetWidth;
    requestAnimationFrame(() => {
      if (!modalOpen) return;
      overlay.classList.remove('opacity-0');
      overlay.classList.add('opacity-100');
      card.classList.remove('scale-95');
      card.classList.add('scale-100');
    });
    getBridge()?.triggerHaptic('light');
    getBridge()?.syncModalScrollLock();
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('opacity-100');
    overlay.classList.add('opacity-0');
    card.classList.remove('scale-100');
    card.classList.add('scale-95');
    overlay.setAttribute('aria-hidden', 'true');
    if (closeTimer !== null) window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => {
      closeTimer = null;
      if (!modalOpen) {
        overlay.classList.add('hidden');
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
      close();
    }
  });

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
