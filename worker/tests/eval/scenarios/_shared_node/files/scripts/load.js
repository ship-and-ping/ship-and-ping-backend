// 로컬에서 한 주소를 일정한 간격으로 부르는 도구. 운영 코드가 아니다.
const [url, perMinute = "15"] = process.argv.slice(2);

setInterval(() => {
  fetch(url).then(response => response.text()).catch(() => {});
}, 60_000 / Number(perMinute));
