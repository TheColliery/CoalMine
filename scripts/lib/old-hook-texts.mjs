// Is this git hook, whole, a text that a released CoalMine wrote (v2.0.0 to v3.28.21)? Compared byte for byte, with the
// recorded backup id left out. CoalMine writes no hook any more, so the list is closed: one row per text, with its versions.
import { createHash } from 'node:crypto';

const WRITTEN = new Set([
  '72542855e53f3253d3466b6301466a38d6524cf7edc47ddc72a7a05b9779e6ab', // pre-commit, v2.0.0
  '766574a56df5eb984f176922ad6df17a7cb8e0cf7fe7390cf4eac8a72c497bbb', // pre-commit, v3.8.3 to v3.14.0
  'dfcc54d5d0b3d03efbc70b88aa708f64eb30dc0165fa318b5443f1791eaa7ce9', // pre-commit, v3.8.2
  'd1ea94cbe99b6cd81ddc8266871f606c4762381da5213834311076c6c2c41423', // pre-commit, v3.7.11 to v3.8.1
  'adff2a26ae5e94708253daf6fd947f3404cd89fc1fe978aef3337050758d7555', // pre-commit, v3.7.5 to v3.7.10
  '8dc685ae6c77722fda3d7bb2ea40d250fbf7135628064e598f1b73274176e213', // pre-commit, v3.7.4
  'c14c43890210958b575a86cb0612b69d9502e92ebefebb5a90290373adf6f860', // pre-commit, v3.5.0 to v3.7.3
  'e76a80901a2b218d008cf821e54395403b7e6afd2963bfb168ea9c7960c81974', // pre-commit, v3.4.0
  '71866e3dce35fd9dcd905547e5750d0dd197643e38cfa7d6e5fbd28dff9f60d1', // pre-commit, v3.3.0
  'c4b0a5a4c9f1724dde2a4081e8d684a02dfcc2494e973c9d2374a99a8723a49a', // pre-commit, v2.6.0 to v3.2.1
  'd432de63d8f5ab9a7251349c874929993b5fae81cb38069fe86249d8b25e202d', // pre-commit, v2.4.0 to v2.5.0
  '47162f21bb1e937642be886cda1ae4f32de194da8707a80bdc4f558c198792d1', // pre-commit, v2.2.1 to v2.3.0
  'fd3ee39953335553055c848f7b4063b7d2db102a24ad2461445554b1c744d7d2', // pre-commit, v2.2.0
  'fdaf9204cc2154497eea1200397bc6b01cbc02ebaf65c54318907123d8ebbcc9', // pre-commit, v2.1.0
  'c24df9d6fb009475d9aa350ccb21ff578b9d7f6c768692fddc7905b6f96c8f95', // pre-commit, v3.18.0 to v3.21.1
  '1a6fc695a2b4d70178ac2aaf66a8202a88902d8ea07ac375de7dfe499bdd843f', // pre-commit, v3.14.1 to v3.17.4
  'e0995c33869bb1693324f24f03af44e1fd826e53b3b6dc72d6f5e8929db2b5ab', // pre-commit, v3.21.2 to v3.23.x
  '2704ec8422caf732e1bb1521e180f467b74ce170e00cf86d948c7d81737ea071', // pre-commit, v3.24.0 to v3.28.21
  'f25525b52c1b2d6d85dea5bd98cfde475b7aed6eeb1489cdaa48ed2928fa4646', // pre-push, v2.0.0
  '1f229c7eaecb7900b25a157073df2ed8385ab21c7fe063e29e8022fa38504db7', // pre-push, v3.8.3 to v3.14.0
  '7acee58002a90553bf3d79175f5c0b6304037519216f50537e884bea3809971f', // pre-push, v3.8.2
  '08b4978b4eb4948331fe2a2af3305f47877e402791ca36eaa672b785060237ef', // pre-push, v3.7.11 to v3.8.1
  '23ab5dd76ad5ae1d1f289033a90558e514236981d6f92b412d396ee625671bec', // pre-push, v3.7.5 to v3.7.10
  '5824550decfab964fb145147073dce780b54a67759fa89cfbe6fdaf25f5d5c23', // pre-push, v3.7.4
  '1ef1372104b70297415b83a797b00672306f3fec2811e64e5e30b31869fd93a7', // pre-push, v3.5.0 to v3.7.3
  'a7fd6e524d35b117e6e47cc2df69bd178a64a9e5762a239f4b0112e607677aaf', // pre-push, v3.4.0
  'ec5619fab812fd11f1f71d6b2900bb265f8d7dc5e19e0fc610366f22dfb5c19c', // pre-push, v3.3.0
  'c405f66690308f1f2e559e1ca88992433cf8fe7afe2f47d5aa415bcd2733ee92', // pre-push, v2.6.0 to v3.2.1
  '972756c64fb4094ba3302c712e99b6582f7cfa61d8e75c3331f3c11c11ca3745', // pre-push, v2.4.0 to v2.5.0
  '0c7e09908a2741ab82b66624df069ddf11f2a902d608c0109fa0104d3d171ff8', // pre-push, v2.2.1 to v2.3.0
  '0aa311b3f23ee312a22da2ca282c89c15c456cbb8b97f3a4bafa35f0049b468f', // pre-push, v2.2.0
  '95e613a0a133c33496af6a0d64ffa72f32f2f84116afcbcffa298f6693e95978', // pre-push, v2.1.0
  '1e38e4acc92cf41a627027330ed2511f40778752b23783f93e29905b4f1f7bc0', // pre-push, v3.18.0 to v3.21.1
  'fa4b8935a67df548adfc9e4886b4d65ee6a0f5084816fb7c372e4c42c7e05c7f', // pre-push, v3.14.1 to v3.17.4
  '8963b46fe72f031d71288683790cfe508e659cc96886a46f7b2ec414488f28f0', // pre-push, v3.21.2 to v3.23.x
  '2e7a8d5aebd19a8ce51e06e343d73e63689904b7da9cb7934839becdf0cef222', // pre-push, v3.24.0 to v3.28.21
]);

// The texts from v3.24.0 on: the only ones of ours that stop every commit (pre-commit) or push (pre-push).
const SINCE_V324 = new Set([
  '2704ec8422caf732e1bb1521e180f467b74ce170e00cf86d948c7d81737ea071', // pre-commit, v3.24.0 to v3.28.21
  '2e7a8d5aebd19a8ce51e06e343d73e63689904b7da9cb7934839becdf0cef222', // pre-push, v3.24.0 to v3.28.21
]);

// The number of texts on the list: a cell holds the whole list to it.
export const LIST_SIZE = WRITTEN.size;

// The four texts from v3.21.2 on.
const FROM_V3212 = new Set([
  'e0995c33869bb1693324f24f03af44e1fd826e53b3b6dc72d6f5e8929db2b5ab', // pre-commit, v3.21.2 to v3.23.x
  '8963b46fe72f031d71288683790cfe508e659cc96886a46f7b2ec414488f28f0', // pre-push, v3.21.2 to v3.23.x
  '2704ec8422caf732e1bb1521e180f467b74ce170e00cf86d948c7d81737ea071', // pre-commit, v3.24.0 to v3.28.21
  '2e7a8d5aebd19a8ce51e06e343d73e63689904b7da9cb7934839becdf0cef222', // pre-push, v3.24.0 to v3.28.21
]);

// Is this a hook of ours from before v3.21.2?
export function hookRanScripts(text) {
  if (text === null || !isOldCoalMineHook(text)) return false;
  return !FROM_V3212.has(createHash('sha256').update(text.replace(/^want='[0-9a-f]*'$/m, "want=''")).digest('hex'));
}

export function isSinceV324(text) {
  if (text === null) return false;
  return SINCE_V324.has(createHash('sha256').update(text.replace(/^want='[0-9a-f]*'$/m, "want=''")).digest('hex'));
}

export function isOldCoalMineHook(text) {
  const plain = text.replace(/^want='[0-9a-f]*'$/m, "want=''");
  return WRITTEN.has(createHash('sha256').update(plain).digest('hex'));
}
