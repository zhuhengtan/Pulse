window.voiceAudio.receive((value) => {
  if (value.type === 'caption') document.querySelector('span').textContent = value.status
})
for (const button of document.querySelectorAll('button')) {
  button.addEventListener('click', () => window.voiceAudio.send({ type: button.id }))
}
