// One-time microphone permission. The hidden capture page cannot show Chrome's
// prompt, so this visible page asks; the grant is shared by the whole extension.
const message = document.querySelector('#message');

navigator.mediaDevices.getUserMedia({ audio: true })
  .then((stream) => {
    stream.getTracks().forEach((track) => track.stop());
    message.textContent = 'اجازه داده شد. این تب را ببندید و در تب جلسه «شروع رونویسی» را بزنید.';
  })
  .catch(() => {
    message.textContent = 'اجازه‌ی میکروفن داده نشد. بدون آن فقط صدای تب رونویسی می‌شود؛ می‌توانید در پنجره‌ی اکستنشن میکروفن را خاموش کنید.';
  });
