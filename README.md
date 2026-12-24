# 현장컷

작업 전후 사진으로 완료보고서 링크와 PDF를 만들고 고객 서명을 받는 서비스. Node 24.2 이상만 있으면 되고 설치할 패키지는 없다.

- 실행: `npm start` → http://localhost:4100
- 테스트: `npm test`
- 유료 전환(입금 확인 후 수동): `node server.js --pro 이메일` / 되돌리기 `--free`
- 데이터: `data/` 폴더 전체(DB와 사진). 백업은 이 폴더를 복사한다.
- 환경 변수: `PORT`, `DATA_DIR`, `HOST`(기본 `127.0.0.1`: 이 컴퓨터에서만 접속)

## 임시 주소로 보여주기 (무료, 시험용)

`powershell -ExecutionPolicy Bypass -File share.ps1`을 실행하면 `https://….trycloudflare.com` 주소가 나온다. 끄려면 Ctrl+C.
켤 때마다 주소가 바뀌고 PC가 꺼지면 끊기므로 실제 고객 보고서에는 쓰지 않는다.

## Railway 배포

1. Railway에서 New Project → GitHub 저장소를 고른다. `Dockerfile`로 자동 빌드된다. 볼륨이 없으면 첫 배포는 일부러 실패한다.
2. 서비스에 볼륨을 연결한다. 마운트 경로는 `/data`.
3. 다시 배포한 뒤 Settings → Networking에서 도메인을 만든다. 포트를 물으면 로그에 나온 번호를 넣는다.
4. 유료 전환은 Railway CLI에서 `railway ssh`로 들어가 `node server.js --pro 이메일`.

다른 곳에 배포할 때는 HTTPS 프록시가 `X-Real-IP`를 접속자 주소로 덮어써야 하고, 앱 포트를 외부에 직접 열면 안 된다(시도 횟수 제한이 이 주소를 믿는다).
