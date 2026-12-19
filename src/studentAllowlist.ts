// Salted 128-bit hashes + per-ID XOR-encrypted display names of the 349 authorized Year 1 students
// Extracted from Öğrenci Grup Listeleri (GRUP 1-5). No plaintext IDs or names stored.
import {
  getDefaultLabGroupForHash,
  getLabParentGroup,
  normalizeLabGroupValue,
  doesLabTargetMatch,
  upgradeLegacyLabGroupForHash,
  type LabGroupValue,
  type LabSubGroup,
} from './studentLabDefaults.ts';

export {
  getDefaultLabGroupForHash,
  getLabParentGroup,
  normalizeLabGroupValue,
  doesLabTargetMatch,
  upgradeLegacyLabGroupForHash,
  type LabGroupValue,
  type LabSubGroup,
};

export const STUDENT_AUTH_MAP: Record<string, string> = {
  'db9a123a099f13a9e7dabf8ceeb3d07f': 'I:tr|DgUWGgEUYAQPhBrFyg==', 'e20be3ae04699bc9ab51e0b4d1b334d1': 'I:tr|tLaxuLS0uL2rvF9EJUFEVlFES0RATUE=',
  '9882011e1ccf81f83bd0a8eafd49d0dc': 'I:tr|wcjayMep2sjNwJg=', '695cb4938644fe24e202ab7b736dcd7a': 'I:tr|Jy48LiFPJy4jMXH7jw==',
  'd55fa3aca2b95934292f6524bcde19a8': 'I:en|/vL5+veT8v/y8cejws/JwsHM1s8=', '76e4fe27213a1ad5181b749d85bf0ba3': 'I:tr|zMTJzMTVocnA0j0yXL/qJjkw',
  '53c1c5ffd526e0a27b1963d726a69c3e': 'I:en|5PLz9vni5Zf18sJOOtPPqsvcycPI', '12fac0ec871a3264489853b0ecd66b6e': 'I:en|syRQrKHAI2ehrA==',
  'c96fd599bce47bf4627e054521332ce8': 'I:en|RcSexLBUIELEsM5EMMNEMA==', 'c39c9daa2e0f719720e49eacdfe1336f': 'I:en|3sXSWy+/1N7f0H2YwxgT',
  '78d3049742882a20f28091b3be5120b6': 'I:en|VExASEMtWkxESIXphOfpjIWLiIGMg5GDlYs=', 'fecabae6d3f85eb2442013ee6f64f3ba': 'I:tr|8n4l8vf64pvweItOWA==',
  '01595fa578d45b5c501124ddf04e82aa': 'I:tr|HhgQDxh9GA8ZGKI=', '6343ecd727f203610fca29bde32bb1cf': 'I:en|FR0CFXAAHxwRBA==',
  '5c18ae6dc61c7b9ec5e840a905d52ea4': 'I:en|wsrVwqdEEd3G1ezz/vE=', '094234a61d5be908c287e64ea7fc9bd8': 'I:en|CRYKHRYDc5DUEq+9uKu6sA==',
  '482da9b8c037ef77a21df7aeed9fdec3': 'I:en|YXlkbWFhaWgMbctDN6fMzsvORAA=', 'f45979d1b3900f0282117835f0a71e90': 'I:en|zkw42szN3tuoylJZREI3XFZFVlVY3Ic=',
  '64f6e3f58a72f7579b1b33070a32cf1d': 'I:en|t6+9q6MqXqDOqTpltQ==', '6a19daa4d45f8386363bd8887246affc': 'I:en|a2huf2Z4a2Jna2sFZ2xxZHc=',
  '242c7c0f35d136c46ed6a23fcfa5e096': 'I:en|UFhVUFhJPVhQ2Vaoxr+vqqKvvA==', '3fdb178466b2d46150344e2288306467': 'I:tr|lYOCkfAUYJwUYF1dV1g=',
  '54887549fdee2765274c87a7e6fca1e1': 'I:tr|p6C+MUWssNW+NmClsw==', 'e8c634348dac2cfb59b3edb6d81912e5': 'I:tr|Q0tGQ0taLkhOW046wqrZy04UxsvF',
  '54e36b0858a89cbba357fc7253ba242d': 'I:tr|YmR9ZXB/EXxkY56LnpSekQ==', '86e0e95bda7246ba575c3bfbbbcccac0': 'I:tr|ZXpzfnMfdH5vc5eY',
  '49689054af57879fed69036af66e2a31': 'I:tr|tbawoaamtby5tRl3EhESdxkWG5TTFRcd', '9a954351b05628d129e5a6675ff09117': 'I:tr|+eHn4PXy9ZTg9aCpyLordLKvqbo=',
  'ebfd036bd91bbed6e51d1a1f76f620de': 'I:en|0Nza3M+p00050E0sVU1CTV5ITcia', 'adb23f104431b88e019db5a83b4a1358': 'I:en|KzQoPzQhUSK1wf35bxv/7vvu',
  '0c2042f8e697741d45cce14e0ca5a12d': 'I:en|goWSi4XggZmEBOMd', 'f624a22261321e65f0a7974091575029': 'I:en|T1xVXFo8V11OVOQ=',
  'b63b2afbdc50692f9de590ad08d15c25': 'I:en|7eXo7eX0gOvl8lhQPVhLT1hT', '038c8295f544f6f726f3b4979acfa0a1': 'I:en|qKGkrL3JraynLT3XrdnC3czB',
  '549b937fe91ed3e53647ad8963a955c7': 'I:en|wMlBNcOly8DXyAh8guwPWoKIiZ4=', 'e6de8d6cea88175b11af535ef4e81c5f': 'I:en|6ODpYRXu4IXtZaly/KNt',
  '3656de407a8c56e216ebaed0d1c54424': 'I:en|DUmPClCPgO6dgb/lLjAoLg==', '454ba4ce9601fc9e372df29e693ed9f4': 'I:en|ARkEDQEBCQhsDaQsWMirqay9ow==',
  '6423d27555e0151e1121a4210d1ff222': 'I:en|/Hco5/HtcAT6lNXSxdzSt9xTJ9vdXio=', 'c03c985ba3d9b182ee6d2cef1547efea': 'I:en|Li04JSctIkwjIH3rrw==',
  'f38668514b0ef5fbfe1cc25b7dad2b95': 'I:en|bRn77OT6/In85xgB', '5cb882939569868b6698c465c0e74921': 'I:en|iZGXkIWCheSAgVbeqlhb34Q=',
  '309867eaa3863748784573327fbbed22': 'I:en|l4+dCn6A7oWHgvN5PQ==', '096342fd905571b5e2ce7a47b5ae183b': 'I:en|Ag0WBRBkHYfYByMq',
  'ed207fa3afebc0de8d1edbb786d21cd6': 'I:en|WtOnWVY3WUJFNz0orfc=', '7beafa379cdf98efe86013690f735fcd': 'I:en|ZWlxZWcEd2tlZSg=',
  'bebc29810dd06a7a1a60ca7584f4d73c': 'I:en|qbaqvbaj07iyobs/ZLuyPkq0', '47b8bd5c82e931135fd8c3b6130f90c3': 'I:en|dW5pYG9gAeKm5Rnv/WoubRk=',
  '6ba8b563471ed97849477edf85d85246': 'I:en|rKu3tK/OvbvOpaOmoylt', 'eb0f798c593062bef29853142e547e60': 'I:en|tO80J7XBP1E8tahLSlk4V0pNW1lb',
  '20a3d155b4551a64a2a34cbdfc35ab46': 'I:en|r7Csu7Cl1bE2Y3NweGc=', '6bdcc8db8e53b959210ca3d1f686ac1b': 'I:tr|TkVMz7tFK03Pu2h7bhpje2N2e33xrn4=',
  'd22f376ffa10bc0a695b3c075ee38e78': 'I:tr|GxUCFR1wBBEYBBAdGA==', '0e449f7e0f45251f4180ce94805ae6df': 'I:tr|7vjweQ31nfr854n9',
  '865bdc0f854ac3cc84ed3faf2552ab96': 'I:tr|8OP18JHi9Od1Afh1MQ==', '7a4de47dbf66de3db30991a30d39dccb': 'I:tr|CAEEDB1pGggPCNisvbW9tLQ8SA==',
  '03c5e510e89ff612a383ee98e7ff5c02': 'I:tr|MTIlPzYjV7LpNvF9CfeZ8vbg7Pf04g==', '2b8c3c766fc35112bbef2966beb49cce': 'I:tr|fGp9ZG5hD+qxbnN5dHlq',
  '60fe26d98fcbcf05faa86873f83ab4db': 'I:tr|XVRRWUg8UVlOSKDZxc5EMNDJzsHQ', 'e8a5cc1071e6716f4ec89656ede4a429': 'I:tr|VVjQpDTXiE7XiKw=',
  '47a7bb002214cdadf728fd369e92a75b': 'I:tr|8KV+dmETeHZh988yXya84zw6', '79b50f11cc567b1eee7635552f290ff0': 'I:tr|qv8kLDtJPSghKCVcRMCbRFc=',
  '8cd678bb90f1ccab3d80a445d7865e35': 'I:tr|hZebEmb2j4OFg5n/GkGekZOW', 'd7e6969cd88db6ba4f9e3df038f4d060': 'I:tr|j4SPmeqPgZiPhx51d3J3/bk=',
  '0a466ecc9df596a16e90020241a7880f': 'I:tr|+fj78/id/O7x/Bo=', '7b0e3b6432468471ab8fdb0a9081b62f': 'I:tr|pLunsLuu3j1opHNxFHvwqmFu',
  'fc796af1e5998bba81268eedf1b73f74': 'I:tr|yEwZ3cTKwq9MCOrp5O5mIuQ=', '9dd79ed57ecddb0694c04275e419ef48': 'I:tr|FBMZGgAbCwsTcszBxNfMycw=',
  '16893a8f3ba9e529312659e595d08b3b': 'I:en|QWlkYWl4LE1nZZTStDZDnJY2Q5mHL1o=', '07627b4d0e5c4387875b173fc96d6b91': 'I:en|Ng4IDxodGlu4/A0CEKfDDQ==',
  '433e8a0ab680e00178c71d8890ead855': 'I:en|TmZieStKeXhnaj4=', '24ec613bf50b156a2fdebe3bb6776604': 'II:tr|V1RXMlNRU0A=',
  '7ebfce4d8001b030cd5444bd2176c35e': 'II:tr|2d7az8nS2N671mBydGVobgFtbnRqcANvYmds', 'f8c2ddd8f1404620ecf4a7108f750a1c': 'II:tr|8vr+8v2T/ubp8p6CjA==',
  '31f942fd7347ccda5d64ad654697eaf4': 'II:tr|UVJbUldaQTPQhZObjP6ZHUKMnB18ug==', 'e4051322a78237157abe682457f74dcd': 'II:tr|DwkYGRIdBnyZ7AIXGQ==',
  '1ad526b5a6423144b9b660ededc84b3a': 'II:tr|PjckIzhWMbXqOHP0q20=', 'dfbda380a8306034645408808b7c70e8': 'II:tr|0d3d0cKw1d1UIIXrn4Sbioc=',
  '162e27a6062a2574729a268ea62ab9d0': 'II:tr|ERyU4JXOER5wEQwUFw8=', '903a2654a1aa2a8f43b7ef76610273f3': 'II:tr|ePiMZX1uHHd9bj0oJQ==',
  '7d31937f74eebfd228bdfaa711fab99c': 'II:tr|PC8zOS8mSiErOGNya2xjcA==', '967a320959c044d114789b5342a57e7f': 'II:tr|qKOovs2pLnuhqN0=',
  '49af7eaf37b5a4d1d3e255e596d69d83': 'II:tr|5OlhFYXg9+Drhab9Iiun0y0=', '3a01bdb1bb07b1713ae6100bfc7c385f': 'II:tr|4O34aBzqjP/t/kxCxplJ',
  'e737d6982390e9683564a1146e7f8a3a': 'II:tr|FQoWAQofbwQGA2/loQ==', '829e7a04a0996bc0b291fd10fdc9afba': 'II:tr|/+f68///9/aS81HZrT3ZrVBPXFM7Wk9X36s=',
  '45d5ffcc208cd7b7b5a852dae93d1d03': 'II:en|sLanMUW71bu0ptmttqm+OmW1', 'a71b85ea313eb71306e54730095c425b': 'II:en|q6ArcbqkrqHPrg4TEhqT5wU=',
  '6f76dc273ba898c103690ddd8bd575f3': 'II:en|yr5CRU5WLs2ZVdTS', '785d75e007d83fb7d02d04fe569b384b': 'II:en|3NPI3tuy18HX3A==',
  '3f5a1195b001075d47de7beb3cbdc53b': 'II:en|srWgubXUrrG7oWABY3RtdHU=', '4df8496e57a56df3af1b1134f92d1cf3': 'II:en|0srYTzvFq87SxmZtA3dseg==',
  'f208b9fbb99ff3c1df76cc81e3f19ca3': 'II:en|7fVwKv3ulHci7ujjaDLt4g==', 'b69dcc64b4ddc58789a9ea2284369683': 'II:en|9KF6cmUXY3Z7f5j5gJiSmIs=',
  '11462576888e19a2d430ae46760cbf5e': 'II:en|4uTsgerg8+Dq9L7l', '1ac6509d6336cac2b5bd204d31c7aa8c': 'II:en|S825W07KlUUoTP+qcnF5Zg==',
  'e196c1a85e2cf1322106f960bfb87b42': 'II:en|cXdmZwJsY3gCaZCBnJCe', '513ec98fb5b8ad72e7e5d337e2a60540': 'II:en|aXFrZWlpYWAEffPhdgL8knE19/5vG+A=',
  '11b2c6125eb897ba6415ee8ab20dac56': 'II:en|OzK6zjheOb3iMGHlsHQ=', '39132fe98c43da4a98f171b14a403654': 'II:en|oCRxrKa+x6azpgVu5rlpcea5d2rjuWty',
  'a371b5540473864abab91ca4c61bab4a': 'II:en|y8POy8PSps3Hx0slRElFR0s=', '27ca926b20a2ad9a57a1eb9b904d2498': 'II:en|W1dRV0QiUUNPR8+73FgG1g==',
  'd1fe61de50ac3d228c2afaee17deadee': 'II:en|o7ajqaOswid8pxAeCRif6w==', 'ace67645aac1eca2cc69d45508c2ad3c': 'II:en|Bw8GjvsYCmsJDlhPRCpeT0dPRkbIvA==',
  'daa6f075a6bda037e2a02fc790992491': 'II:en|8env6P36/Zz58rCm1LW5srS7', 'bbcec2cef82944cd30990b2c60e170f1': 'II:en|FQ2RyhETl8gfcxEKFRYEDgQJ',
  '0ac3bb07fbda41c7710d2d59c2d70085': 'II:en|hJKaE2ef95Kcmv/xeT1+Cg==', 'acd9fc40ff47193d28b6c4d6abfe0c3d': 'II:en|hpSUkZCB9ZERZdfawrvcWA3Q',
  'dfd1ef4a565b7f45256830c8d85cda99': 'II:en|YnR8cBFheH9wYw==', '89855e835499c1cfc41d66b577045395': 'II:en|+OD99Pj48PGV9iQrRS4kNyQipvME',
  '09cac3acef8d7a959c264d9217d21f85': 'II:en|f3xrcXhtGXp4d/CRlJmJkZ2RgQ==', 'e0d017665106b37d49cf7e84d2983f81': 'II:en|V17WolQyUFdAQCdGPy8qKyc8',
  '32d8c070628f4500a03de6443007bafc': 'II:en|FwUJARBkBQ8Dh49f', '7d02fa37604087e038b81e4fb86a811a': 'II:en|i4WShY3gi4GSjOHs6Ww2',
  '48903cbe5ffd7c7c22860f2245bbe97c': 'II:en|aXxv+Y12HXhveXF5', '1955d0a5af4678fce6d11fc56a1ffb2a': 'II:en|62EV9uTr8PeF5Ki3J1M=',
  '4d8f37dc06816d189e0c65180c67472c': 'II:en|5pJhbmNuAmx3cJ32/O/86fx4Iw==', '0e2bacb39dd452288b8a6433e896409a': 'II:en|eWZ6bWZzA2Jwb+Hu',
  '617582fa3f18c8746c5a31e66a79633c': 'II:en|7eXy9uWAYyfl7KzYIw==', '3808fbf10645684448dfbc291aa7ae7a': 'II:en|QcqVRExQW0gpS1dCU01KTA==',
  '04c2380811022e1056e0927c9d2d016c': 'II:en|V1ZRRFZXI8CVWXf3g38=', '9d1224ef0c9dd7d0232a538731e2faea': 'II:en|Oi07OjJfvOklPYyQ',
  'd1221f17c52ad255fa3ec58518a5afd7': 'II:en|rLutrKTJvSp1u7yypTNH', 'd8fbd6507b09f10b052ddace981329b7': 'II:en|KSspTCctPCAtIg==',
  'bbe027851430c371cf94f4fbcb194bf7': 'II:en|FRIHl+MeEnMdBpyLiAtQj4DugI+KnJk=', 'c7ab5e1e1a8d5207034af5044cb5d887': 'II:en|ISqh+yRFLjApJtc=',
  '9886119372b9111d46a75391343b7b2f': 'II:en|Hw0EHg1sHxlsH6C2vK6j', '9c77403cb7231a237aff7e6a97007377': 'II:en|hIqdC3+C74yOgXkKDBceDAs=',
  '2f53f7514af1fab998254017a1f273ef': 'II:en|fn9kYxFzfmtwfbzI', 'c34fe75a3723bf7f9fd8aec0da8830c7': 'II:en|moiFDXmBiOmCnOXj',
  'eb5dd6cf481e3ec5094f142dacedb977': 'II:en|a3Nua2QKbem2ZvaCg5gVUZOM', '362a08e81cb8af9b17c2a15617a4f627': 'II:en|4+viah7ljvfr5RUAYQoUExU=',
  'a51c604ad400b75629f3ce924e4502a2': 'II:en|Zzzn9PTj7oLp52zhpQ==', '89dd15018b6d72a6460669c14e537388': 'II:en|QktZS0QqS0bOuvGEnYSQFU+QElY=',
  'cf1534ac6d32b2a6fb39d874b140779e': 'II:en|7mo/4uHo54n95lFTQEohSk7Fn0Cx', '4ecfcf83e388b6f66266c62b6487c044': 'II:en|Z2B3ZHEFa2Rj4Sa20VUKxA==',
  '811933cebaf57136b0f5893e03608a42': 'II:en|en16H3FqbR/9ue6abH7pre6a', '9ff161757ad389b6925bec1d98d90468': 'II:en|d2h0Y2h9DemdZmRnagZkY39jaGLsmA==',
  '72246d40c21345a60142547095d25cee': 'II:en|BByA2wBlBgAcCQh8guyZlpmC', 'c492a401fc7e7d7fc7ed6323d493cef1': 'II:en|2+NfBf+62+j78Q==',
  '7016afa18395644d99dbd2876e0192bb': 'II:en|BCJ3GTYtdxU2k8kiJZLnLw==', 'd00e2c07cff02b464072acc711ce19c4': 'III:en|jJSJgI+PhIbhgKb8Lab8LiMs',
  'd65c2d82c8dc26e63923681af3727482': 'III:en|JTmj/DBAJTQoJQ9iEYHUDA8HGA==', '47012d59c244f536704a566945e50838': 'III:en|h5ybnIWFiIHpjoLdBQQP',
  'd92131194d52b91b9f962933d1ceae15': 'III:en|dn/3g3UT94N9cKvfTyQuPTwjJg==', '39c44a42d68a05e14f0c2300320dd8b5': 'III:en|h5+Ci4eHj47qgTUiNT1QKbTAPjG7/w==',
  '61ecad1b4c5e482b9c5ae36db7881e71': 'III:en|Cx0CCwNujdgAC7c=', 'c2a3680458fb2af16dcfbcaa7a245d39': 'III:en|hIWahPGEnZAUT3ARHAQZHh0RGxEe',
  '2043d40d7182b5ebcd843c570262029d': 'III:en|GpDkGAcRGhV0H8LUzEM3yQ==', '443cb2262180bee148e81b44e8e7e165': 'III:en|raKloMypq6nMvIeUioeN',
  '9069227f9add26dbb62700d192e504a9': 'III:en|LSohKKvfTzUqJ6+83byxqbyk', '273cc49821199cf1dea5290e6e8baeb9': 'III:en|I6ndISw0TSOq3l9aO0JaTU5B',
  'f94757c13365ac3be2f93f3bc90f8715': 'III:en|oKyqrL/Zu7igsB4=', 'f00f75f40a7f5fb412e18c906e4bb750': 'III:en|JC2l0SdBJCMzIFI+U0tMX0o=',
  '0c9ac10b6ebf5884ea629c43fd458746': 'III:en|MDYnJi02MUOg5E9MQUs=', '4a26d632bbfd35500422b1f65fa58d38': 'III:en|HEmSmo3/j5CTntg=',
  '9e0b099c4af4b4d4106f82e886b4b940': 'III:en|bOyYZGl+fXIIYAsZCwQGAw==', 'ed15036b616cf0f95eeb73f1329bca9b': 'III:en|LiOr308tKier37iz',
  '7c71b12ff104cfb88db5c633092c8afe': 'III:tr|Fw+TyBN2BQMSE1q5/Ts2M7/kMTs9', '67737696918a6f14e59bd3e688d2e408': 'III:tr|lp6BlvOKlhZNF/MP',
  '45f9383da0d86a340b601e293501148e': 'III:tr|eX5iYXobfX51f0vAmkhR', 'e2ccba74f611c190d6a6f47c50ad8c08': 'III:tr|8Pn7/eqY+vfq+YM=',
  'ff58058b41f56f606200c04f546ff526': 'III:tr|4+/p7/ya/+j/9I/s6uHoax/1', '3ce41ab2276b582ceca9f1229e03d660': 'III:tr|d2RydxZl9ap69aZx',
  'c93c64897446a43cbcc901c5c413cb26': 'III:tr|197Uy97Rv1wD0Wp4dQ==', '964d2eb07a6d83988dd207181384b510': 'III:tr|TVpTWks7Wt+FWpY=',
  'c72ab37739c88c78f7404aebead04fee': 'III:tr|1s3QuM3K2cK3zhMWFxsA', '1301188d5ef9f3a19b7f9bbfddc9cf99': 'III:tr|9un14un8jPjj/HVg',
  '36f9f6a686dc7097927b21f4999c0769': 'III:tr|BgcCYw0WEWMHFnt8dnPzh2U=', '832666ffadf8f79172c6f5413f17d5dd': 'III:tr|noYDWYqSleeJAxvv6ovg7ufubjU=',
  '19fa0918bc29dea751dae8be38ba4ef5': 'III:tr|CR4ZCgBriMwEB1dd', 'cbde7599e2882429305bb7ab2530f2e9': 'III:tr|Q1Fc1KBYMFLUoDglJg==',
  '2c818ec2773a8cef0e8bdff01e5590e1': 'III:tr|Y+K95L9zYAFvdE0/UE1eVA==', '54a9f19b15e32b39b4d0799d8ed8738d': 'III:tr|9uDz4eCF52Y5YArG1bRQJNjc1do=',
  'b560ac8491e2d4ff6074299a6c4e087d': 'III:tr|bWTsmG4IYG16bAVx', '3ba0f5b59ff8a801d9810847702ba989': 'III:tr|qKGso7i/za+it4KJAliHiA==',
  '1f44c40e869128978f14473c2655a029': 'III:tr|ycHMycHQpN3R10JRN9SQWFtWXFjagFJL', '73d6784ecfa0531ef720c9fe1e7150b6': 'III:tr|WllfTldIWlZeX8movyx3qLs=',
  '92aea5f578725d9e3f973e7587353464': 'III:tr|wcbEQB/Oo0YdwtBcKNY=', '64e1b1c009f1dc8e5ecba88833d4eaca': 'III:tr|1l4B38/cvV4L0zo3',
  'c2cb70873ed11d2e41a7d8ff71ccd9b8': 'III:tr|XFXdqV85VFxV3aFaVDFaUF3SllhC', '97d9a4caacb6ef967c9b07527885989e': 'III:tr|tKyxuLS0vL3ZOlaQFU+DmPESR5KZlA==',
  '7c9a598149473ae6aae1ef194fd885ac': 'III:tr|MKH+OyNCNiM2Iy0=', 'c1d2792c60adb3e67558beec67c7bf72': 'III:tr|WkVZTkVQIFrDnD8yP1M3NiG3wz0=',
  '418d1403e24d95360cf3f4e3831eb220': 'III:tr|LrnNMzgwXTE8JAwO', '98d7cce6358af4ce1bb471968b37b1d6': 'III:tr|DR0YEB0OdJfTEfB4DPY=',
  'bf6a30cdf91c62ee48b4c66d77ba1204': 'III:tr|+OTxfiHxnfnyeSX69Q==', '45b8303b0d51343f82c743bda0890f97': 'III:tr|ty5xoaspXaasvxlyeGt6cA==',
  '4f33dda47930f405632deb763a1f1187': 'III:tr|pS9buKqlvrnLshYblNAeGQ==', 'dbaaa0b99b3670db90e93bc30b6bb98f': 'III:tr|FmKBgJPyk4CbmfD/',
  '13cc266286219ba1c464cdcc7a32b3c7': 'III:tr|KKn2r/Q4K0okrrJGQyJbS05PQ1g=', '6a70fe9f440d066f3288df79098ac2ff': 'III:tr|z83MxM/Eqs7Mx4XxG2EKhfEThfFxbnv/pA==',
  '5606d838dd847d85e5832c321a7a7b07': 'III:tr|XlhJSENMVy1IQWkd64349/jj', 'da4aaf2da7ed822b2fa7d9dfff792ce7': 'III:tr|Lzc6KyBOIC80TjwpPLjj',
  '46c7b4c6b9e8d7a17c23a86816333ce7': 'III:tr|SENOwrZUJsWBSYyPgA==', '09a851e34a2b859fee631755b5918e37': 'III:tr|f3N1c2AGbmdy4r1d',
  '890f160c290959e5674465ee3911f0e7': 'III:tr|7+z74ejnifr85SM2OVczOLPpNjk=', 'fdddb54c922f006c67bc82fc1d4b673c': 'III:tr|kZmUkZmI/JqJjoKIh+mLiIWIhQ==',
  'a64035239ddd923c18e8e3d77d23b9e2': 'III:tr|FxYNCngTGQEZHAsTHxA=', '5f233b6ab08389c82f6aa82ac536ceac': 'III:tr|mhBkh5X0moGG9Kuzrq+nLlq4',
  '281e65210058721850011cedeb3b0d8a': 'III:tr|g5sHXIfijJeQ46SjtK0=', '30652b60becbf56c925ec480ca6ac2cc': 'III:tr|qqu8v96wq6zduKskUKMkUA==',
  '277e91a7c093d28cca0a2ebbd8708c62': 'III:tr|Ny8oOy5aKT82vsY7Vj03Lzc=', '05fffeeebf71c0a8b220e28e8c71bb2c': 'III:tr|rqKkorHXpLa6smsfem10fnE=',
  'f761c7158a1c8c2864a45e51afe7dafa': 'III:tr|GhKb7w1/CwqbwbyvzqWvvK+loS13', '6ea581e406752f3c20b640c4cc434f1c': 'III:tr|3NveXirX37re1S13qMmoraCuKnW8o6o=',
  'aa106f7bcd49758ccec5bb7fbba51e42': 'III:tr|0olSRdOnUVZb085ePyi74D8s', 'f010b17106b672856c28d00b9a6525dd': 'III:tr|6P7g7OP4/43v7IaBi5OL',
  '197d387a0e8b7fcb01667ea8a9aac4cd': 'III:tr|AQoXEA5lHAARDt+rVQ==', 'c63362336daedf95007d0795ff131da9': 'III:tr|hIybn4zph4yaDT/Nyq/ExsPGTAg=',
  '4ab7e334fd2afe368a1f26388ae3d2f6': 'III:tr|3eX48f3q+6/N6srT2cGYfSbd1g==', '0596ed5c174da89bedecc672d28f1b51': 'IV:tr|DgkAiPwCDRVsiSP89XkN8w==',
  'd15d8625131969956d42831f4bac0b75': 'IV:tr|ioKKhO+LgAtRjsKxt6G3', '0097f23ef7b21a2bd0f5d70cb3cfb6cd': 'IV:tr|JiUjMjU1Ji8rJ30T8LRy9616YX57dA==',
  '350aafb76f719da500471cb99214b9c1': 'IV:tr|PDA2NyRFJDwhKp/FGhU=', 'eae075f0e73623db758c77b67e8c8051': 'IV:tr|sq2xpqy5ybutpAZCkI4=',
  'bc6ef7c9ac54a6953cb03b03295c1e2d': 'IV:tr|LSQhKThMKT4pIhpxe2N9b2lvYA==', 'cd79d7f27e65c19b3250e7a0af3f93fd': 'IV:tr|QlFHQiNHRk3AtGEbaHppcnhy',
  'f1cbffc25f172932a2d1b76a1993dada': 'IV:tr|0NfA2dey0dffshAdEB8=', '9128e699dbae7d824b0a46e9fffbfb40': 'IV:tr|qLWwPkq02ri7Po9E0pY=',
  '7aab1d8479bf7142c15b2c3c638f2cc6': 'IV:tr|ytjVXSnRudjS0qc3bA==', '19f4629b0f098492eed569f3190f21fc': 'IV:tr|R1RYVE9UWzVeVNHJ',
  'fc4467a6b3e00132e0f017a6b75fb2aa': 'IV:tr|Y2tq6p5gaw5vdN+rV9+r', 'd84b898d9d47415290cf568579a76ec0': 'IV:tr|XVFRXU48RV1P2Nc1RyEmNaPXNCit9yU8',
  'df447a18e92d6f42ae3f92d8b6923696': 'IV:tr|cHnxhXAWdPGGer2/2jlsoLuuug==', '4870d7ffec464542f817350fb1abbeac': 'IV:tr|9/52AvSS9+v+cQzcsNLRVQ7bxcLd',
  'fb463f8a0f79a65297c44ce20250faca': 'IV:tr|kRBPFk2BkvOKnHx0cfWu', 'b14f0d41ba5b86a2366cc241f40d8920': 'IV:tr|cXl0cXloHHlueZH/ihxYno0=',
  '09467f0fdaa2a743836a30c93694c3d3': 'IV:tr|S1PPlE8qTl9YS8w=', '999e7728076423191f48184a6ac39273': 'IV:tr|wNjezM+t2MDI1Gsf/Y/obDP56uFvKw==',
  'd2ce061d648bf2bf006aadf7208a7013': 'IV:tr|vKqiK1+nz62qvf2c/eX483gi/fI=', 'c94ddaf6fa1ed5b508450c20afea0f3b': 'IV:tr|zsfVx8imw8DDpkZMX0xOTA==',
  'dfd247eb70cd946b7e065c0dfdd39583': 'IV:tr|NDg+OCtNLyg/JloxOyM3OyAxOyMz', '5b796ad4c04254318b66adaeb34ea15b': 'IV:tr|vLSjp7TRNG+wuqWopbY=',
  'f11ae56928b9eb4779e8505bcddc0d13': 'IV:tr|HxcaHxcGchkHBvjh', 'c9ba7b927e8c30cd0844e6641e0e7b83': 'IV:tr|s6ywp6y5yauopURR',
  'f89284575e64c783b1dce071bf324273': 'IV:tr|gQ15m4iHnJvpjPDn7A==', 'a1878390c598cf3936bceaf24f20a623': 'IV:tr|ARkEDQEBCQhsA4Gane8MU4ILf5uBCX0=',
  '3b3f0180be5268406eb44d68d1796198': 'IV:tr|gwVxjYWH4oaEjKbSMA==', '07d403475c053be0290892cb72d72516': 'IV:tr|dn9y+o5tHnh3bLaj',
  '59fa530eb44676fcc858b5ded60edd80': 'IV:tr|+/L3/+6a9//u/8vCzaPC2sfKzQ==', '765684b5def7b37c1c0a8661b03837f6': 'IV:tr|eWZ6bWZzA2BmcXd8EnV38bV59oJ5',
  '501eefec53775498950dc7143329f760': 'IV:tr|0VsvzN6/XAnF1ExD', 'cfd7f7c3b4c4bbe862590367dacb917e': 'IV:tr|4PhkP+SB8+Dv4M+tqr27rqE=',
  '70b15d8a555258743a03963ae6dfb6d8': 'IV:tr|2q5MW1M+TUs+X+Xk+/b5', '26ba2b41003438c490f240bdc2bcfb9e': 'IV:tr|zsfEQjbEw6bfQtej+aPXMw==',
  '54af981851999b9002386310b68ebce8': 'IV:tr|1NVEHkMHxaDB0kYy1kYy', 'bddbf5ff54b27190953b1b13848ad056': 'IV:tr|uz9gsK8/YLHcvVxRX9uEQl1U',
  'da5949c5e9e29369c7467027f2fac531': 'IV:tr|f3ht/YlyGntydwEQZA+A9BIFCofA', 'ff71355e292de4fff757b58c387fb2d1': 'IV:tr|nISZkJyclJXxmVEl3tjQwbXeVgPP2d7d0A==',
  '6dfda25781a9ff79858f6139eb986885': 'IV:tr|GAAdFBgYEBF1lo5MRc25Qg==', '16f2a190e8de072f0cc50e3662af631d': 'IV:tr|FxmW4hxyl8yW4qu4yrm/qb8=',
  '6d4c5591ac677fb1b6b76b8344489171': 'IV:tr|REJcUk5ZUjdQ1HOhqyxztQ==', 'fecc499a5003ae77d040d528e127d539': 'IV:tr|bTjj6/yO7+Lv6YPWGg==',
  '641ca1d3f595c441f04cb615d1f3ab95': 'IV:tr|d39gZ35+c3oS8SP69nYo', '680c3d7cc05daa479060c4f271e2aa45': 'IV:tr|9/Ty4/r+9/pyBlQ/Xklc268=',
  '4839241def8b9939d7c7e59f0d3bc431': 'IV:tr|PEirudi5szt/PANwNPb4', '3eb8f8f6851e7c2faa9a406401ff0701': 'IV:tr|3r6wxNHYVCDCsPf0+flxBfb0+w==',
  '1d005b7707ef411e4e50d733a5b2ad72': 'IV:tr|ODA5scU9VS8wLIGSmxNn', 'ec22d6b059ddf554e1f2d1002a0e13c4': 'IV:tr|PUmqsbiy2be4qhADDg4ACmEKABh+',
  '07bff6e53ed17e3a9130d16d96b4ade2': 'IV:tr|I3atpbLAobOhprvL2snQ3dc=', '01dbe5fece7191d09f002aaa30934fb4': 'IV:tr|s742QtK5vaC5v+H6',
  'b7b0caf3dcc3b8660f0e2a57426ed1a2': 'IV:tr|HWmLnJT5nhpPgM+QRw==', 'e69df61ce9e4616cdd080944a4bbc8a4': 'IV:tr|HBUQGAl9FhIPFzY=',
  'c2999831d85e9f82dbc32ed1b8281442': 'IV:tr|+/J6Dvie+X0o7AId', '3692f43a69e506c857d3970e966d6cd4': 'IV:tr|GAAdFBgYEBF1B9ZSCVMn07fWw9bT3sY=',
  'd247592f49796d0e07026d3b14bdc1b2': 'IV:tr|dWd4fRRwcXrwhK3XsDRhvLqyuQ==', '9b54fa48251c1964cada0b880e7a51c4': 'IV:tr|//b5+fKX9u3l9kI7LS4hNw==',
  '44a0112a87b9459f386a3ecc2db8e345': 'IV:tr|4uvu5veD4ezx4sk=', '2960c5e12af06bef7da1cf67f8ec9085': 'IV:tr|QUleWkksz4tJQEE1zg==',
  'dee4be0c9e42676fa232623a4dce1b3d': 'IV:tr|6f756uCL/+rj6kUuJDwoJD8kKTY=', '5f7df9e3d0ae503f7e308cbdd8d04c45': 'IV:tr|dOS7amJ+fmIHdL+2vz9k',
  '39e999ae0df4b57f68cbef100dd520e5': 'IV:tr|gQVaio6HiOYFUIGQmpU=', '147915d5855132ffdb2b9ecb879cf90d': 'IV:tr|6p58a2Nge3wO7UyUmRlGlpWRjIs=',
  '908dd720202cfe6f887a41de98d37dad': 'IV:tr|CgYPChITZwoSD3F9fXV0EHFiYn1vYA==', '4495e067f291888fc1949261cce3d9cd': 'IV:tr|kJEAWpaF5AdDi0FCSg==',
  '69a1ce62631517af3002931412ce0c65': 'IV:tr|orG2r6WqxK+hryqi1i2l4aLW', '318048b98973a9ff2481272f5c1e3d65': 'IV:tr|CwwZAAxtDwgKjolYNV5UT1Rb',
  'f64786794592c6e4593ee80d0a2b8b74': 'IV:tr|SlxPXVg5TVZJVQk=', '920d984cbfd9a09d279c3746a326f78b': 'V:tr|ztXcxtW01dbW1dDZwsfG',
  '5aa68a22d996c6aae2b1220655ec5d36': 'V:tr|8Oh0L/SR9nIs/I3m+P/56m479w==', '1abd12fb54b511743d6b55d39891b110': 'V:tr|Z2FwcRN394N4drc=',
  'df5225644ff2e33a4a691d1c199a8daa': 'V:tr|+/L69pf6+P/2+goL', 'bfc784ed36effe3435e47cc9137e936c': 'V:tr|Ym5obn0bdGn4vCA7VTexxTkyMDs=',
  '2ebd60864968bdaa0a3abe4280ad557e': 'V:tr|FmKZgJOch4DylAJ2lIeS', '4fec415f88e14aa4afff4befc15bb398': 'V:tr|nZWChpXwiZmclKS3',
  '70a22af8a42310ba33649f38901268a2': 'V:tr|FRgEEQYRGnQWFQEKGRV4AREUHBEP', '98cb08a18664f08483309e65da128d04': 'V:tr|FEGakoX3kZaFgsSvzkwIzsE=',
  'cfcfdeea340e434adc04319e2af07766': 'V:tr|LjYhOj1PKyqr8Yuc', 'cc260e549f88a3fd413a0bce968fdf8b': 'V:tr|g/cMFQYJEhVnBd2CVVtM',
  '507eeb6bbbb7cb4dd7ba628598b9f2bb': 'V:tr|AHSIjwB0ieSBgLU=', '3a671f121c612f997e2a9ed82e6033c7': 'V:tr|h5SCh+aHjYeI',
  '61c788e949ec72290b87810f660899ef': 'V:tr|fe2yY2t3d2sObDk6LSo=', '0a4b1aa83e69033d316bd8e23d4506ab': 'V:tr|JCwhJCw9SSglrcNTOLDlITy37T8k',
  '79f3228f95f4bf7dafd5d2e90c793c73': 'V:tr|qLC2saSgpMWkrktIzJc=', '39fa7e768b5da5d954d7f83c17347a27': 'V:tr|MDcvJzsxI0ImoQhRCtNXCNo=',
  '437aa99d660656f9d5ebf5f3d1cc7547': 'V:tr|i5OZDnqHi+qLjhAKGQ==', '634dc2fcaf6aa31d014fe3a6bec0bb7b': 'V:tr|xpNfQkAlxoLBtXj9ufqO',
  '5f5e2753b0bde92d7d5bfa9dc369abeb': 'V:tr|z8fKz8fWotHDztWhWTFaXkNaXFBQ', 'b239b783efaedf8298503dcfe262cf5e': 'V:tr|tztPs7I7T9+rvuHl7I3p+P/s4w==',
  '327f1cac8aa29848f48fa5c4ff8e3aa8': 'V:tr|ykYy0MPM19Ci1FZFWNOJW0I=', 'ed46fd01ba27155ea23d9f510c8d12e6': 'V:tr|oquuobfDsayqIFfHJHG9o6Kp',
  '0886484a14041724101c438e73136610': 'V:tr|OT4iITpbOjc6PPuuYg==', '33781407dc1653d2fb0057bbedb8a156': 'V:tr|3t3IydTd0rzd1/7gcCs=',
  'd58e5540df832b483fdea9805cd26670': 'V:tr|WkVY268/RkpSSid8o6k=', '035b4975a98d2c6e1a2299edac1ebfce': 'V:tr|zcXS1sWgwdrB0q6k',
  'e4831bcefaf8d104103f6d2ad738f7f8': 'V:tr|VV1U3KhTXThcXQ2E8BI=', '5f740f5bf786c8d2a8d7b0d7e67c082e': 'V:tr|8Oj1/PDw+PmdeXyeCVKNiOyHD1qWgA==',
  'a6de1544be0ad3980d3d466c1426b4a8': 'V:tr|8Hgn+en6m/B/KqCnKHc=', '820ec956658454b3c3f39438dcf8b309': 'V:tr|1cPQwUM3p97HQuU2LilbMDo1Oinawg==',
  'a89ab9fd79cb24d3bd26c95b44d1d2b9': 'V:tr|qbq9pK6hz7auo+isYmU=', '2d769108ac174bc3db82e2aed00de689': 'V:tr|TF1aXShbScuPQUU=',
  'c5c67defa7b2f5835ce16971e0e51e81': 'V:tr|yNDWzcTVpc7EzfHi7uLt', '3e267b72ba9e7ecb704c6764b9399a61': 'V:tr|JyA3JDFFoPsgKw==',
  '2d1b9b49a7cd87db85dc46f7c9e80ba9': 'V:tr|lJiemIvtDkqImdaiXA==', 'c1595a342641d05ba4fd794ae7627291': 'V:tr|K6/3JyguJkspLldXRCXBtcCbwbVJ',
  'ab3efe4b8dd0712bfe53f10d701fd6c1': 'V:tr|rq2xsqmvK3SkyMLS19bawQ==', '714495be62cd08b3366bb5209da0fd09': 'V:tr|jgRwk4GHA1yM4AscCo3YAAMLFQ==',
  '420a29a5b2160533625e1a833fa48989': 'V:tr|5u/07/yO6/zv97rcz8jP1NnP1V4C0Mk=', '4f2ea4d55a18da48b411241928e28c68': 'V:tr|TV1BVl1IOEvTp4WJkegNVomADHiF',
  '749f28aef40619def5d200da230e12e2': 'V:tr|7fr97uSP9u7j+4iQ', '7f4b6f67c7592fd86af58087caaac1bc': 'V:tr|ZnN6cxJ3efaDfX36jg==',
  'cb436620063e62cec05cf5309ef90c7e': 'V:tr|++P+9/v78/KW9+RsGIjp42sv6ePn/+c=', '641654e144df0790688ffbdde23a86a8': 'V:tr|Oig3v8s4OjVbL/Dv7f70',
  '7f55a02ab2f19e56b624b2fe7bedc322': 'V:tr|XlZBRzNYUkNSQQ==', '9a3388e3ea9cebe08f2469eb93568d8c': 'V:tr|SVFCUTBVWVJVQ6E=',
  '199a4d0cc97ac0261f87ff34eb11a78e': 'V:tr|x8HYwNXatN9QJAmX4x8SBxaWzQ==', '6ad5e62d6af262989d1dfa81db17f8a8': 'V:tr|FBwRFBwNeREYF3kdFp3HGBc=',
  'd752ebc67cedb80e1d77d8229aedbdf2': 'V:tr|sbw0QNCysTVutW035Ozw', '3c65be506ce89f110f4cdc7a6f3f4bc7': 'V:tr|CQgTFGYLEw4HBbPHJQ==',
  '348c0717c8533d71b62e59b9b1d49ba7': 'V:tr|mIebjIeS4oeQhUhD', '2b15461e0c6c000d3fcfb00c6598fc5b': 'V:tr|dn9q+o59ex5wa8q409dbHw==',
  '1f4a0f8517592e8d93f9d803c152b3c3': 'V:tr|9OLx5uuH7Obl5sPWUgk=', 'ffe1283ca901c8293ee608b67eaf80af': 'V:tr|7ezv5+yJ+uj7bd4=',
  'fbeff99375e17c39a353c495eb724377': 'V:tr|bmdy4pZlYwZt5d0DEANhGAQVBxA=', '26b9cf5a29026d85aff30fa8646455c3': 'V:tr|++NmPO/38IL454EJfYWM7YaMn4yVEEqVF1M=',
  '92bddf514e1a65d55ce7741f2309cb53': 'V:tr|SciXzpVZSitYToKN7I2ViImCCHyU', '9993f0e80e975da1e6b8bf724af12747': 'V:tr|3sbVwsmnQhnCwQMWG5Pn',
  '4ec7becf4b46a9e10e5054f1a4177a57': 'V:tr|QUZRRcezTSNHRqMpXbfNqaigKV23saQgew==', '8591179f508108c6cd446c9b2633862a': 'V:tr|veY9ITU5WDw9NX0J6w==',
  '85fbe2c2b85300ffdb9c57443e36cc85': 'V:tr|mBFlh5SblpSb9cBEG8vC1Q==', '0edb0084d2fb490f58ec0c22fbb16f1d': 'V:tr|nY6YnfwfSoaIH/o0LSmi+Coz',
  '84409471ca29ae84fba956856d5f7be4': 'V:tr|PzM1MyBGJy0yJxZN', '94c7d53ebb25562a0dabb76a8f8cb47e': 'V:tr|UlpXUlpLP1pNWmQKYWVmf2FjeWs=',
  'c93a92b732e4d9a4b18c8d1736571c18': 'V:tr|8OPv44Lj8fH14yU=', '7f1058f0aaa95fda1b90a3c0a8c8dac2': 'V:tr|7PTp4Ozs5OWB5DE6LF8+u+E8Pg==',
  '509edac96fc7e29454bbb52d1a9831b4': 'V:tr|anliaG1ieX4M7zZ1Af0=', '61a9baf241d8fd9aceb05e5637d27316': 'V:tr|e3P6jnIefH96f/n64w==',
  'a6e132a8f567e5ff14f213862b47fc23': 'V:tr|2PHz9eKw0eLj/Dwz'
};

export function normalizeStudentId(raw: string): string {
  return String(raw || '').trim().replace(/[\s-]+/g, '');
}

export function hashStudentId(rawSid: string): string {
  const sid = normalizeStudentId(rawSid);
  const s = 'inonu-tip-2026|' + sid + '|d1-gate';
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  let h3 = 0x85ebca6b | 0;
  let h4 = 0xc2b2ae35 | 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul((h2 + c + (h1 & 0xff)) | 0, 0x85ebca6b);
    h3 = Math.imul(h3 ^ (c + 0x9e37), 0xc2b2ae35);
    h4 = (Math.imul(h4 ^ h1, 0x27d4eb2f) + c) | 0;
  }
  return [h1, h2, h3, h4].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

function deriveNameKeyByte(sid: string, index: number): number {
  const s = 'inonu-tip-name-2026|' + sid + '|' + index;
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return (h >>> 16) & 0xff;
}

export function decryptStudentName(sid: string, b64: string): string {
  if (!b64) return '';
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) ^ deriveNameKeyByte(sid, i);
    }
    return new TextDecoder('utf-8').decode(bytes).trim();
  } catch {
    return '';
  }
}

export function encryptStudentName(rawSid: string, fullName: string): string {
  const sid = normalizeStudentId(rawSid);
  const cleanName = String(fullName || '').trim().slice(0, 120);
  if (!sid || !cleanName) return '';
  try {
    const bytes = new TextEncoder().encode(cleanName);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i] ^ deriveNameKeyByte(sid, i));
    }
    return btoa(bin);
  } catch {
    return '';
  }
}

function deriveDirKeyByte(authHash: string, index: number): number {
  const s = 'inonu-tip-dir-2026|' + authHash + '|' + index;
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return (h >>> 16) & 0xff;
}

export function encryptDirectoryName(authHash: string, fullName: string): string {
  const cleanHash = typeof authHash === 'string' ? authHash.trim().toLowerCase() : '';
  const cleanName = String(fullName || '').trim().slice(0, 120);
  if (!/^[a-f0-9]{32}$/.test(cleanHash) || !cleanName) return '';
  try {
    const bytes = new TextEncoder().encode(cleanName);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i] ^ deriveDirKeyByte(cleanHash, i));
    }
    return btoa(bin);
  } catch {
    return '';
  }
}

export function decryptDirectoryName(authHash: string, b64: string): string {
  const cleanHash = typeof authHash === 'string' ? authHash.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{32}$/.test(cleanHash) || !b64) return '';
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) ^ deriveDirKeyByte(cleanHash, i);
    }
    return new TextDecoder('utf-8').decode(bytes).trim();
  } catch {
    return '';
  }
}

export const ADMIN_STUDENT_ID = '01260102038';
export const ADMIN_STUDENT_HASH = hashStudentId(ADMIN_STUDENT_ID);
export const DEFAULT_ADMIN_PASSWORD_HASH = '25be9d153053e43e3de8b19857b85e4cd3d806568ba6e19ed5c9106f5821d527';

export function isAdminStudentId(rawSid: string): boolean {
  return normalizeStudentId(rawSid) === ADMIN_STUDENT_ID;
}

export function isAdminStudentHash(hash: string): boolean {
  return typeof hash === 'string' && hash === ADMIN_STUDENT_HASH;
}

export function isValidAuthHash(id: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
}

export interface StudentAuthMatch {
  hash: string;
  last4: string;
  group: string;
  prog: 'tr' | 'en';
  name: string;
  labGroup?: LabGroupValue;
  source?: 'allowlist' | 'custom';
  isAdmin?: boolean;
}

export function verifyStudentId(rawSid: string): StudentAuthMatch | null {
  const sid = normalizeStudentId(rawSid);
  if (!/^01\d{9}$/.test(sid)) return null;
  const h = hashStudentId(sid);
  const rawMeta = STUDENT_AUTH_MAP[h];
  if (!rawMeta) return null;
  const pipeIdx = rawMeta.indexOf('|');
  const metaPart = pipeIdx >= 0 ? rawMeta.slice(0, pipeIdx) : rawMeta;
  const encName = pipeIdx >= 0 ? rawMeta.slice(pipeIdx + 1) : '';
  const [group, prog] = metaPart.split(':');
  const resolvedProg: 'tr' | 'en' = prog === 'en' ? 'en' : 'tr';
  return {
    hash: h,
    last4: sid.slice(-4),
    group,
    prog: resolvedProg,
    labGroup: resolvedProg === 'en' ? '' : getDefaultLabGroupForHash(h),
    name: decryptStudentName(sid, encName).trim().toLocaleUpperCase('tr-TR'),
    source: 'allowlist',
    isAdmin: sid === ADMIN_STUDENT_ID,
  };
}

export function isValidCloudDocId(id: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
}

function fallbackCloudHash64(sid: string): string {
  const s = 'inonu-tip-cloud-v1|' + sid + '|prefs-doc';
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  let h3 = 0x85ebca6b | 0;
  let h4 = 0xc2b2ae35 | 0;
  let h5 = 0x27d4eb2f | 0;
  let h6 = 0x165667b1 | 0;
  let h7 = 0xd3a2646c | 0;
  let h8 = 0xfd7046c5 | 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul((h2 + c + (h1 & 0xff)) | 0, 0x85ebca6b);
    h3 = Math.imul(h3 ^ (c + 0x9e37), 0xc2b2ae35);
    h4 = (Math.imul(h4 ^ h1, 0x27d4eb2f) + c) | 0;
    h5 = Math.imul(h5 ^ (c + h2), 0x165667b1);
    h6 = (Math.imul(h6 + c, 0x85ebca6b) ^ h3) | 0;
    h7 = Math.imul(h7 ^ (c * 31 + h4), 0xc2b2ae35);
    h8 = (Math.imul(h8 ^ h5, 0x01000193) + h6 + c) | 0;
  }
  return [h1, h2, h3, h4, h5, h6, h7, h8].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

export async function deriveCloudDocId(rawSid: string): Promise<string> {
  const sid = normalizeStudentId(rawSid);
  if (!/^01\d{9}$/.test(sid)) return '';
  const input = 'inonu-tip-cloud-v1|' + sid + '|prefs-doc';
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fallbackCloudHash64(sid);
}

export async function hashAdminPassword(password: string): Promise<string> {
  const input = 'inonu-tip-admin-v1|' + String(password || '');
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fallbackCloudHash64(input);
}

export async function deriveAdminWriteSecret(password: string): Promise<string> {
  const input = 'inonu-tip-admin-write-v1|' + String(password || '');
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fallbackCloudHash64(input);
}

export async function deriveAdminProofDigestB64(writeSecret: string): Promise<string> {
  const cleanSecret = String(writeSecret || '').trim();
  if (!cleanSecret || typeof crypto === 'undefined' || !crypto.subtle || typeof TextEncoder === 'undefined') {
    return '';
  }
  const bytes = new TextEncoder().encode(cleanSecret);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let bin = '';
  for (let i = 0; i < view.length; i++) {
    bin += String.fromCharCode(view[i]);
  }
  return btoa(bin);
}

export function verifyStudentHash(hash: string): { group: string; prog: 'tr' | 'en'; labGroup: LabGroupValue } | null {
  if (!hash || typeof hash !== 'string') return null;
  const rawMeta = STUDENT_AUTH_MAP[hash];
  if (!rawMeta) return null;
  const pipeIdx = rawMeta.indexOf('|');
  const metaPart = pipeIdx >= 0 ? rawMeta.slice(0, pipeIdx) : rawMeta;
  const [group, prog] = metaPart.split(':');
  const resolvedProg: 'tr' | 'en' = prog === 'en' ? 'en' : 'tr';
  return {
    group,
    prog: resolvedProg,
    labGroup: resolvedProg === 'en' ? '' : getDefaultLabGroupForHash(hash),
  };
}
