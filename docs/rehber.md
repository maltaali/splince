# Splince rehberi

Kısa yol haritası: kodu GitHub'a gönder → homeserver'da kur → güncelleme gelince iki komut.

> Docker kurulumu, yedek alma, geri yükleme ve Android derlemesi GitHub'daki otomatik testlerde deneniyor.
> Cloudflare bağlantısı ve gerçek telefonlar ilk kurulumda denenmeli. PM2 kurulumu, yedek ve güncelleme elle denendi.

## 0. Kendi bilgisayarında denemek

Node.js 24 veya üstü yeterli, Docker gerekmez. Komutları proje klasöründe çalıştır:

| Komut | Ne zaman |
| --- | --- |
| `npm install` | Yalnızca ilk seferde ve `git pull` sonrasında. Gerekli paketleri indirir. |
| `npm run build` | İlk seferde ve kod her değiştiğinde. Web uygulamasını hazırlar. |
| `npm start` | Sunucuyu açar. Tarayıcıda `http://localhost:8080` adresine git. |
| `npm start -w desktop` | Masaüstü uygulamasını açar. Sunucu açıkken, ikinci bir terminalde. Adres sorarsa `http://localhost:8080` yaz. |
| `npm run dev` | Kod yazarken. `http://localhost:5173` adresinde değişiklikler anında görünür. |

- **Durdurmak:** terminalde `Ctrl+C`.
- **İkinci kişi:** aynı adresi gizli pencerede aç. Gizli pencerelerin hepsi kapanınca o kimlik silinir. Üçüncü kişi için başka bir tarayıcı kullan.
- **"Port dolu" hatası (`EADDRINUSE`):** sunucu zaten açık demektir, ikinci kez başlatma.
- **Sıfırdan başlamak:** sunucuyu durdur, `data/` klasörünü sil ve uygulamada **Ayarlar > Sil** ile cihazı temizle.
- **Telefon:** bu şekilde denenemez, çünkü bildirim, mikrofon ve şifreleme `https` ister. Homeserver kurulunca dene.

### Hangi dosya ne işe yarar?

**Kaynak kod: kaybetme.** Git bunları kaydeder. GitHub'a gönderdiğin sürece bir kopyası orada durur.

| Yer | İçinde ne var |
| --- | --- |
| `web/` | Ekranlar, tasarım, şifreleme ve telefona kurulan uygulama |
| `server/` | Sunucu |
| `shared/` | Sunucu ile uygulamanın ortak dili |
| `crates/` | Şifreleme çekirdeği (Rust) |
| `desktop/`, `android/` | Masaüstü ve Android kabukları |
| `docs/`, `README.md`, `AGENTS.md` | Belgeler |
| `scripts/`, `deploy/`, `.github/`, `splincectl`, `Dockerfile`, `docker-compose.yml`, `ecosystem.config.cjs`, `.env.example` | Geliştirme, kurulum ve yayınlama |
| `package.json`, `package-lock.json` | Kullanılan paketlerin listesi |

**Kendiliğinden oluşanlar: silebilirsin.** GitHub'a gitmezler, komutlar yeniden oluşturur.

| Yer | Geri getiren |
| --- | --- |
| `node_modules/` | `npm install` |
| `web/dist/` | `npm run build` |
| `desktop/dist/` | `npm run dist -w desktop` |
| `crates/mls/target/` | `npm run build:mls` |

**Yerel test verisi:** `data/`. Yalnızca `npm start` veya `npm run dev` çalıştırınca oluşur ve denemedeki sunucunun verisidir.
Bu klasörün olması, burada yerel test yapıldığını gösterir. Homeserver'da ise aynı klasör gerçek veridir, **orada silme**.
Mesajların okunabilir hâli `data/` içinde de yoktur; o, tarayıcının veya masaüstü uygulamasının kendi deposundadır.

**Git'e girmeyen ama kaybedilmemesi gerekenler.** Bunların yedeğini sen tutmalısın:

| Ne | Kaybolursa |
| --- | --- |
| Homeserver'daki `.env`, `data/` ve `backups/` | Sunucu ayarları ve verileri geri gelmez |
| Homeserver'daki `.backup-key` (gece yedeğinin anahtarı) | Şifreli yedekler açılamaz |
| Android anahtar dosyası (`.jks`) ve parolası | Kurulu APK'ların üzerine güncelleme yüklenemez |
| Kendi 12 kelimen | Cihazını da kaybedersen kimliğin geri gelmez |

Emin değilsen `git status --ignored` çalıştır: "Ignored files" altındakiler GitHub'a gitmeyen dosyalardır.

## 1. GitHub

Üç kavram yeterli:

- **commit**: değişikliklerin bir fotoğrafı, yalnızca kendi bilgisayarında.
- **push**: commit'leri GitHub'a göndermek.
- **tag**: bir commit'e sürüm adı vermek (`v1.0.0`). Splince'te bu, yeni sürümü otomatik yayınlar.

**İlk gönderim.** Önce GitHub'da boş bir `splince` deposu oluştur (README ekleme). Sonra proje klasöründe:

```sh
git init -b main
git add .
git commit -m "Splince 1.0.0"
git remote add origin https://github.com/maltaali/splince.git
git push -u origin main
```

Depo zaten varsa ve içinde dosya bulunuyorsa üzerine zorla yazma; önce içindekilere bak.

**Sonraki her değişiklikte:**

```sh
git add .
git commit -m "Ne değişti, tek cümle"
git push
```

`git status` neyin değiştiğini gösterir. `.env`, `data/` ve `backups/` `.gitignore` içinde; GitHub'a gitmezler. Öyle kalsın.

**Yeni sürüm yayınlamak:** `web/package.json` ve `desktop/package.json` içindeki `version` değerini yükselt, commit'le, push'la, sonra:

```sh
git tag v1.0.0
git push origin v1.0.0
```

GitHub'da **Actions** sekmesi Docker imajını ve masaüstü uygulamalarını hazırlar. İlk seferde, depo sayfasındaki
**Packages > splince > Package settings** bölümünden imajı **Public** yap; yoksa homeserver indiremez.

## 2. Homeserver'a kurulum

İki yol var, **birini** seç. Diğer uygulamaların PM2 ile çalışıyorsa PM2 daha tanıdık gelir. Docker daha yalıtılmıştır.

### PM2 ile

Node.js 24 veya üstü gerekir (`node -v`).

```sh
git clone https://github.com/maltaali/splince.git
cd splince
./deploy/pm2.sh setup
```

Alan adını (`splince.maltasphere.com`) ve boş bir port sorar, uygulamayı hazırlar, başlatır ve bir davet kodu yazar.
Sonra Cloudflare Tunnel'da yeni bir adres ekle: `splince.maltasphere.com` → `http://localhost:8080` (başka port seçtiysen onu yaz).
Hâlihazırda çalışan tunnel'ını kullanabilirsin.

Bilgisayar yeniden başlayınca da açılması için PM2'nin açılış ayarı gerekir. Diğer uygulamaların kendiliğinden açılıyorsa zaten yapılmıştır;
değilse `pm2 startup` çalıştırıp yazdığı komutu uygula.

| Komut | İş |
| --- | --- |
| `pm2 status` | Çalışıyor mu? |
| `pm2 logs splince` | Kayıtlar |
| `pm2 stop splince` / `pm2 restart splince` | Durdur / yeniden başlat |
| `./deploy/pm2.sh update` | Yedek alır, yeni sürümü indirir ve ona geçer |
| `./deploy/pm2.sh backup` | Yedek alır |
| `./deploy/pm2.sh restore backups/dosya-adı.tar.gz` | Yedeği geri yükler |
| `./deploy/pm2.sh offsite <hedef>` | Her gece başka bir yere şifreli yedek alır, [aşağıda](#her-gece-başka-yere-şifreli-yedek) |
| `./deploy/pm2.sh close "Splince kimliği"` | Kötüye kullanan bir hesabı kalıcı olarak kapatır |

#### Kaydı açmak ve kapatmak

Kimlerin hesap açabileceğini `.env` dosyasındaki `REGISTRATION` satırı belirler. Homeserver'da `splince` klasöründe:

| İstediğin | Komut |
| --- | --- |
| Herkese aç | `sed -i 's/^REGISTRATION=.*/REGISTRATION=open/' .env && pm2 restart splince` |
| Yalnızca davet koduyla | `sed -i 's/^REGISTRATION=.*/REGISTRATION=invite/' .env && pm2 restart splince` |
| Yeni hesaplara kapat | `sed -i 's/^REGISTRATION=.*/REGISTRATION=closed/' .env && pm2 restart splince` |
| Davet kodunu gör | `grep INVITE_CODE .env` |

Mevcut hesaplar üçünde de çalışmaya devam eder. Yeniden başlatma birkaç saniye sürer ve yalnızca Splince'i etkiler.
Davet kodunu değiştirmek için `.env` içindeki `INVITE_CODE` satırını düzenleyip `pm2 restart splince` çalıştır.

Herkese açıkken hesap başına sınırlar devreye girer. `MIN_FREE_GB` diskte her zaman boş kalacak yeri, `FILE_RATE_MBIT` dosyaların
kullanabileceği en yüksek hızı belirler. Ayrıntılar: [self-hosting.md](self-hosting.md#open-registration).

#### Her gece başka yere şifreli yedek

Homeserver'ın diski bozulursa `backups/` da onunla gider. Bu yüzden yedeğin bir kopyası başka bir yerde durmalı: başka bir diskte
veya [rclone](https://rclone.org/) ile bağlandığın bir bulut hesabında. rclone kullanacaksan önce `rclone config` ile hesabını ekle.

| Komut | İş |
| --- | --- |
| `./deploy/pm2.sh offsite /mnt/usb/splince` | Başka bir diskteki klasöre kurar. Klasör önceden var olmalı. |
| `./deploy/pm2.sh offsite bulut:splince` | rclone'da `bulut` adını verdiğin hesaba kurar |
| `./deploy/pm2.sh offsite status` | Hedefi, son başarılı yedeği ve son hatayı gösterir |
| `./deploy/pm2.sh offsite run` | Hemen bir yedek alır |
| `./deploy/pm2.sh offsite off` | Gece yedeğini kapatır, anahtar ve yedekler kalır |
| `cat .backup-key` | Anahtarı yeniden gösterir |
| `./deploy/pm2.sh restore dosya-adı.tar.gz.gpg` | Şifreli yedeği geri yükler, gerekirse anahtarı sorar |

Kurulum bir anahtar oluşturur, bir kez gösterir ve ilk yedeği hemen alır. Çalışırsa her gece 03:30'da tekrarlar.

- Başka bir diskin veya bulut hesabın henüz yoksa geçici olarak Splince'in içinde bir klasör kullanabilirsin:
  `mkdir -p backups/nightly && ./deploy/pm2.sh offsite "$PWD/backups/nightly"`. Bu, yanlışlıkla silinen veya bozulan verileri
  geri getirir ama **disk bozulursa yedekler de gider**. Hedefi sonra değiştirmek için `offsite` komutunu yeni hedefle bir kez daha çalıştır.
- **Anahtarı bir yere yaz ve homeserver'dan başka bir yerde sakla**, örneğin parola yöneticinde veya kâğıtta. Homeserver giderse ve
  anahtar yalnızca oradaysa yedekleri kimse açamaz.
- Anahtar da hedefteki hesap da sunucunun sahibine, yani sana aittir. Splince'te bunların bir kopyası yoktur.
- Yedekler için ayrı bir klasör kullan. Son 14 yedek kalır (`BACKUP_KEEP`), başka dosyalara dokunulmaz.
- Yüklenen dosyalar yedeğe girmez, çünkü geçicidirler ve çok yer tutabilirler. İstersen `.env` dosyasına `BACKUP_FILES=yes` yaz.
- Hata olursa sana haber gelmez. Arada bir `offsite status` çalıştır.
- Bulut hesabındaki yedeği önce indir: `rclone copy bulut:splince/dosya-adı.tar.gz.gpg .`

`pm2 scale` veya cluster modu kullanma: Splince tek süreç olarak çalışmalıdır.

### Docker ile

```sh
git clone https://github.com/maltaali/splince.git
cd splince
docker compose build splince
./splincectl setup
./splincectl doctor
```

Kurulum alan adını ve Cloudflare Tunnel anahtarını sorar. Anahtarı nereden alacağın [self-hosting.md](self-hosting.md) dosyasında
adım adım yazıyor. Docker'da servis adresi tam olarak `http://splince:8080` olmalı.

## 3. Homeserver'da neye dokunulur, neye dokunulmaz

| Yer | Ne |
| --- | --- |
| `.env` | Sunucunun ayarları ve gizli anahtarları. **Kimseyle paylaşma.** Değiştirince PM2'de `./deploy/pm2.sh setup`, Docker'da `./splincectl start`. |
| PM2'de `data/` klasörü, Docker'da `data` alanı | **Gerçek veriler:** şifreli mesajlar, dosyalar, bildirim anahtarları. Silme, elle düzenleme. |
| `backups/` | Yedekler. Bir kopyasını başka bir diskte tut. |
| `.backup-key` | Şifreli gece yedeğinin anahtarı. Silme; bir kopyasını homeserver'dan başka bir yerde sakla. |
| Geri kalan her şey | Kod. Güncellemeyle değişir. |

Kullanıcıların mesaj anahtarları sunucuda değildir. Sunucu yedeği, 12 kelimesini kaybeden birinin kimliğini geri getiremez.

## 4. Güncelleme

PM2:

```sh
./deploy/pm2.sh update
```

Docker:

```sh
git pull
./splincectl update --build
```

İkisi de önce yedek alır. Kullanıcıların bir şey yapması gerekmez: web ve telefon uygulaması yeni sürümü kendisi alır,
"Yeni sürüm hazır" düğmesini gösterir. Android uygulaması aynı siteyi açtığı için o da güncellenir.

Masaüstü uygulaması Discord'daki gibi çalışır: açılışta ve 6 saatte bir GitHub'daki yeni sürüme bakar, arka planda indirir ve
"Yeni sürüm hazır" düğmesini gösterir. Düğmeye basınca yeniden açılır; mesajlar yerinde kalır, baştan kurulum gerekmez.
Bunun için GitHub deposunun **herkese açık** olması ve `v1.1.0` gibi bir tag gönderilmesi yeterlidir.
macOS'ta kendini güncellemesi için Apple imza sertifikası gerekir.

## 5. Android

**Uygulama derlemeden:** telefonda Chrome ile siteyi aç, menüden **Ana ekrana ekle > Yükle**. Bildirimler, tam ekran ve simge gelir.
Çoğu kişi için bu yeterlidir. APK aynı siteyi açan ince bir kabuktur ve özellik eklemez.

**APK istersen (Windows'ta da olur):** sunucu yayında olmalı, çünkü APK tek bir adrese bağlıdır.

1. [Android Studio](https://developer.android.com/studio)'yu kur. JDK ve SDK onunla gelir.
2. **Open** ile projedeki `android` klasörünü aç. Eksik SDK veya Gradle için sorarsa kabul et.
3. `android/gradle.properties` dosyasındaki `splinceUrl` adresini kontrol et (`https://splince.maltasphere.com`).
4. **Build > Generate Signed App Bundle or APK > APK** seç, **Create new** ile bir anahtar dosyası oluştur, **release** seç.
   Anahtar dosyasını ve parolasını sakla, GitHub'a koyma. Kaybolursa eski kurulumun üzerine güncelleme yüklenemez.
5. Anahtarın SHA-256 parmak izini al (`keytool`, Android Studio klasöründeki `jbr/bin` içinde):
   `keytool -list -v -keystore anahtar.jks`
6. Sunucudaki `.env` dosyasına `ANDROID_APP_FINGERPRINTS=AA:BB:...` yaz, sunucuyu yeniden başlat (3. bölüm).
7. APK'yı telefona atıp kur. Üstte adres çubuğu görünüyorsa parmak izi yanlıştır; düzeltip uygulamayı yeniden kur.

Sonraki Splince güncellemelerinde APK'yı yeniden kurman gerekmez.

## 6. Yedek (Docker)

```sh
./splincectl backup
./splincectl restore backups/dosya-adı.tar.gz
```

Her gece otomatik yedek ve başka makineye taşıma: [self-hosting.md](self-hosting.md#backup-and-restore).

## 7. Sık kullanılanlar (Docker)

| Komut | İş |
| --- | --- |
| `./splincectl status` | Çalışıyor mu? |
| `./splincectl logs` | Kayıtlar |
| `./splincectl stop` | Durdurur, veriler kalır |
| `./splincectl doctor` | Sorunu bulur |

## 8. Projeyi bir yapay zekâyla sürdürmek

Klasörü aç ve isteğini yaz. `AGENTS.md` projeyi baştan anlatır; ajanların çoğu onu kendiliğinden okur.
Rust'a geçiş istersen: "docs/rust.md planındaki masaüstü (veya sunucu) bölümünü uygula" demen yeterli.
