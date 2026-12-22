# Splince rehberi

Kısa yol haritası: kodu GitHub'a gönder → homeserver'da kur → güncelleme gelince iki komut.

> Bu rehberdeki Docker, Cloudflare ve GitHub adımları geliştirme bilgisayarında denenemedi (Docker yoktu).
> Sunucu, web uygulaması ve masaüstü uygulaması denendi. Takıldığın yerde `./splincectl doctor` sorunu söyler.

## 0. Kendi bilgisayarında denemek

Node.js 24 veya üstü yeterli, Docker gerekmez. Proje klasöründe:

```sh
npm install
npm run build
npm start
```

Tarayıcıda `http://localhost:8080` adresini aç. İkinci kişi için gizli pencere kullan: her pencere ayrı bir kimliktir.
Kimliği kopyalayıp diğerine yapıştır, yazış, ara. Masaüstü uygulaması için sunucu açıkken ikinci bir terminalde
`npm start -w desktop` çalıştır ve sunucu adresine `http://localhost:8080` yaz.

Durdurmak için `Ctrl+C`. Deneme verileri `data/` klasöründedir; silersen sıfırdan başlar.
Telefonla bu şekilde denenemez: tarayıcılar şifreleme, bildirim ve mikrofon için `https` ister. Telefonu homeserver kurulunca dene.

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

Gerekenler: Docker kurulu bir Linux makine ve Cloudflare'deki alan adın. Projeyi elle kopyalamana gerek yok:

```sh
git clone https://github.com/maltaali/splince.git
cd splince
./splincectl setup
```

Kurulum birkaç soru sorar (alan adı: `splince.maltasphere.com`) ve Cloudflare Tunnel anahtarını ister. Anahtarı nereden alacağın ve adresi nasıl bağlayacağın
[self-hosting.md](self-hosting.md) dosyasında adım adım yazıyor (servis adresi tam olarak `http://splince:8080`). Sonra:

```sh
./splincectl doctor
```

Henüz sürüm yayınlamadıysan hazır imaj bulunamaz. O zaman imajı makinede üret: `docker compose build splince`, ardından `./splincectl start`.

## 3. Neye dokunulur, neye dokunulmaz

| Yer | Ne |
| --- | --- |
| `.env` | Sunucunun ayarları ve gizli anahtarları. **Kimseyle paylaşma.** Değiştirince `./splincectl start`. |
| Docker'daki `data` alanı | Şifreli mesajlar, dosyalar, bildirim anahtarları. Elle düzenleme. |
| `backups/` | Yedekler. Bir kopyasını başka bir diskte tut. |
| Geri kalan her şey | Kod. Güncellemeyle değişir. |

Kullanıcıların mesaj anahtarları sunucuda değildir. Sunucu yedeği, 12 kelimesini kaybeden birinin kimliğini geri getiremez.

## 4. Güncelleme

```sh
git pull
./splincectl update
```

Önce yedek alır, sonra yeni sürüme geçer; sorun çıkarsa geri dönüş yolunu yazar. Kullanıcıların bir şey yapması gerekmez:
web ve telefon uygulaması yeni sürümü kendisi alır, "Yeni sürüm hazır" düğmesini gösterir. Android uygulaması aynı siteyi açtığı
için o da güncellenir. Windows ve Linux uygulaması kendini günceller; macOS'ta bunun için Apple imza sertifikası gerekir.

Masaüstü uygulaması Discord'daki gibi çalışır: açılışta ve 6 saatte bir GitHub'daki yeni sürüme bakar, arka planda indirir ve
"Yeni sürüm hazır" düğmesini gösterir. Düğmeye basınca yeniden açılır; mesajlar yerinde kalır, baştan kurulum gerekmez.
Bunun için GitHub deposunun **herkese açık** olması ve `v1.1.0` gibi bir tag gönderilmesi yeterlidir.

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
6. Sunucudaki `.env` dosyasına `ANDROID_APP_FINGERPRINTS=AA:BB:...` yaz, `./splincectl start` çalıştır.
7. APK'yı telefona atıp kur. Üstte adres çubuğu görünüyorsa parmak izi yanlıştır; düzeltip uygulamayı yeniden kur.

Sonraki Splince güncellemelerinde APK'yı yeniden kurman gerekmez.

## 6. Yedek

```sh
./splincectl backup
./splincectl restore backups/dosya-adı.tar.gz
```

Her gece otomatik yedek ve başka makineye taşıma: [self-hosting.md](self-hosting.md#backup-and-restore).

## 7. Sık kullanılanlar

| Komut | İş |
| --- | --- |
| `./splincectl status` | Çalışıyor mu? |
| `./splincectl logs` | Kayıtlar |
| `./splincectl stop` | Durdurur, veriler kalır |
| `./splincectl doctor` | Sorunu bulur |

## 8. Projeyi bir yapay zekâyla sürdürmek

Klasörü aç ve isteğini yaz. `AGENTS.md` projeyi baştan anlatır; ajanların çoğu onu kendiliğinden okur.
Rust'a geçiş istersen: "docs/rust.md planındaki masaüstü (veya sunucu) bölümünü uygula" demen yeterli.
