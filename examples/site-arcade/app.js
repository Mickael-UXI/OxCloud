const board = document.getElementById('board');
const target = document.getElementById('target');
const scoreLabel = document.getElementById('score');
const timeLabel = document.getElementById('time');
const statusLabel = document.getElementById('status');
let score = 0;
let remaining = 0;
let timer;

function move() {
  target.style.left = `${Math.random() * (board.clientWidth - target.offsetWidth)}px`;
  target.style.top = `${Math.random() * (board.clientHeight - target.offsetHeight)}px`;
}

document.getElementById('start').addEventListener('click', () => {
  clearInterval(timer);
  score = 0;
  remaining = 20;
  scoreLabel.textContent = score;
  timeLabel.textContent = remaining;
  statusLabel.textContent = 'Valendo!';
  target.hidden = false;
  move();
  target.focus();
  timer = setInterval(() => {
    remaining -= 1;
    timeLabel.textContent = remaining;
    if (remaining <= 0) {
      clearInterval(timer);
      target.hidden = true;
      statusLabel.textContent = `Fim de jogo. Você fez ${score} pontos.`;
    }
  }, 1000);
});

target.addEventListener('click', () => {
  score += 1;
  scoreLabel.textContent = score;
  move();
});
