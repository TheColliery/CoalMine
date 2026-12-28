// The text between the two CoalMine markers that CoalMine itself wrote into a platform config, by sha256 of its form (below).
// Each row is one text of one template in one commit reachable from 1d9a2415 (the list is made by the script that walks those
// commits); the comment says the file, the first commit that has it, and the tags that carry it. A block that is not on this
// list is the user's; a block in which only blanks differ holds nothing of a user's, because a formatter moves blanks.
import { createHash } from 'node:crypto';

const WRITTEN = new Set([
  'dddf44ed1892a308ea3010af5b293b19f49d89246ab9347ee112d47d04727b71', // platform-configs/clinerules.template · first in 19f9a462a · v3.28.18 v3.28.19 v3.28.20 v3.28.21
  '91e9036de08701b2306219b97da008f4871c0d4d560e10e9be1c1c8e4b9369a0', // platform-configs/copilot-instructions.template · first in 19f9a462a · v3.28.18 v3.28.19 v3.28.20 v3.28.21
  '36be6fcba23ba3417ca350361391ff9e8ae222e35fbb56d83aac0b08dc4d4568', // platform-configs/cursor.mdc.template · first in 19f9a462a · v3.28.18 v3.28.19 v3.28.20 v3.28.21
  'b7ca8fff7872cf6cfddef0c3e09d2e5e52eb54d48954c4ad7c5fd23a4bb64526', // platform-configs/windsurf.md.template · first in 19f9a462a · v3.28.18 v3.28.19 v3.28.20 v3.28.21
  'c2155bd415301889304fb3a0f0d49b6a9730583ea73c01c56b2e63dcbe0bba9f', // platform-configs/clinerules.template · first in a4168bd7f · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  'd19bce084708e38a876fc295ab961e44ec39fbdbe0580d19afa064714062186a', // platform-configs/copilot-instructions.template · first in a4168bd7f · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  '6f508f1c3169e8ec5dec03fe033bf0a9fa4ebeb91d9e079bbe5fbe01352e70cd', // platform-configs/cursor.mdc.template · first in a4168bd7f · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  'cc9861db93f3a69de24c807eeee096fe00dfed5920e2443b8ecbdbdb0e1f3c9f', // platform-configs/windsurf.md.template · first in a4168bd7f · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  '531bffcc42ccd8405e7bd4fc9d5d84da1bae51fdd3056ab866326ad892ab0203', // platform-configs/clinerules.template · first in 6e4029f08 · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  '42ba48cb38e8fd080e0c44b0068d90a358ec7628b38b3db12ca2cdc3401b5421', // platform-configs/copilot-instructions.template · first in 6e4029f08 · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  '63774b186f33e765b7681b18e59d7d7f754a499926cd54c7a0c4e8d5babe840c', // platform-configs/cursor.mdc.template · first in 6e4029f08 · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  '0d181ffa259e6889f08e902e763614f777ad3f7024dcd4ebb7de2e0d75af8211', // platform-configs/windsurf.md.template · first in 6e4029f08 · v3.23.4 v3.23.5 v3.23.6 v3.23.7
  'dfc6e236e00274721cbdee68341fa19f6e3e2fb90856a064bd6811990d57e534', // platform-configs/clinerules.template · first in d210e8a5c · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '31086cc9b3ae51eb2fb00d282453bfed4718fc21ca25097f7788413287f78e10', // platform-configs/copilot-instructions.template · first in d210e8a5c · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'f52629a724ada888fd01f1b7640f7f111c8f003fa162f76d5b23afcd4b8e0065', // platform-configs/cursor.mdc.template · first in d210e8a5c · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'ae0a1741fdac5ab1cda7c9cd0fc7bfef9c03181bbfa810cf645bc88b032b0d8b', // platform-configs/windsurf.md.template · first in d210e8a5c · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'd268234bb0e953ef6fce142c6d19a6006655aeb14320295ce5d0b2e9829c55bd', // platform-configs/clinerules.template · first in b3be1e770 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'ed9ea9151cc67a554e659a434b18bb3e2470728aec1d8975d58fafbc62ddc270', // platform-configs/copilot-instructions.template · first in b3be1e770 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '30dc16653617ab6486480a4ee404388ce96e10ff2047394e405b0db128d17818', // platform-configs/cursor.mdc.template · first in b3be1e770 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'e024e0c262aef92f594e14cd2ac8797bd9fcf0a8c0d54d003d568d6e1149b27f', // platform-configs/windsurf.md.template · first in b3be1e770 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '4d36f091a917eacf1bada983ee5d25bb479900989fe4d0348deb8aa526d37ed2', // platform-configs/copilot-instructions.template · first in 948eedbe3 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'ed31f4a72838eb3a1e0a7c16435bdd285fbe0e341b49e4b6e10a246518535713', // platform-configs/cursor.mdc.template · first in 948eedbe3 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '4f5737c586b831aa28f7b279a25400d57824404b552ccbc3e4d2402b934b2c22', // platform-configs/clinerules.template · first in eb07a0570 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '945d18cf96a1a652237e127eb5755e1672bd04b644bafbb657a142c6d19a815e', // platform-configs/copilot-instructions.template · first in eb07a0570 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  '63f1549723841271cc7dd2dd3657c150730a4af7ae008a4781e307e6734c2348', // platform-configs/windsurf.md.template · first in eb07a0570 · v3.20.1 v3.20.2 v3.21.0 v3.21.1
  'bf199e2bb2c29a1f667a993e5260b49b216528232800b69ce93495b5d09c90ee', // platform-configs/clinerules.template · first in e8bc57ee0 · v3.20.0 v3.20.1 v3.20.2 v3.21.0
  '08deac54c605e84590bbfae30d7fedcfc6df3018e2aa1264744a7fadb4f2cf76', // platform-configs/copilot-instructions.template · first in e8bc57ee0 · v3.20.0 v3.20.1 v3.20.2 v3.21.0
  'e454de8db430ba4528a12b63785e05d8209752c7d26a71e927c658967beeac34', // platform-configs/cursor.mdc.template · first in e8bc57ee0 · v3.20.0 v3.20.1 v3.20.2 v3.21.0
  '0a6e8ab1e7916c28ef35e83479ea598abd9fc39868683d2ad285f7a08dfb2842', // platform-configs/windsurf.md.template · first in e8bc57ee0 · v3.20.0 v3.20.1 v3.20.2 v3.21.0
  '8d876b5b83ce41aec626c78079115d742a59206ecc508ccc0ae2ab8ddf008ad3', // platform-configs/clinerules.template · first in 0a4f5d355 · v3.19.0 v3.20.0 v3.20.1 v3.20.2
  '490f0a915e8698cc5071ed47c33a397d4fb6f98cca7ed81a6e6067ca990b1f29', // platform-configs/copilot-instructions.template · first in 0a4f5d355 · v3.19.0 v3.20.0 v3.20.1 v3.20.2
  'b4f45a98ebfb3ab7e5c5a4d15cdcf05c826d67c845e791dcb958d8ed8afa4ed0', // platform-configs/cursor.mdc.template · first in 0a4f5d355 · v3.19.0 v3.20.0 v3.20.1 v3.20.2
  '5f5a21f1b8aa35e36beb3d1008d6f338c248af7d87aa4d769a8137508900468c', // platform-configs/windsurf.md.template · first in 0a4f5d355 · v3.19.0 v3.20.0 v3.20.1 v3.20.2
  '4df14c9db9ecca7068132ec6fc12d85a5a16df16334881fe35ef67d4f28501ed', // platform-configs/clinerules.template · first in bbf6ca61d · v3.9.2 v3.9.3 v3.10.0 v3.11.0
  '28a630a4d798a713ebad5811a4eadce1dea6c54ef1afadd5a5a97a2de0befd55', // platform-configs/copilot-instructions.template · first in bbf6ca61d · v3.9.2 v3.9.3 v3.10.0 v3.11.0
  '2fc3e8d1acfa9f2d7c4dbbe51d05c400b5b77e89e6aec8e2ae75c978a3096de8', // platform-configs/cursor.mdc.template · first in bbf6ca61d · v3.9.2 v3.9.3 v3.10.0 v3.11.0
  '50285da4265f8aff5054bd149ba6554c0c54869245f3f01fc01f480975d4d433', // platform-configs/windsurf.md.template · first in bbf6ca61d · v3.9.2 v3.9.3 v3.10.0 v3.11.0
  '59fbeb4d562d96060a872a85a06e59b4483eec3676002544aebc2e81d5b372ee', // platform-configs/clinerules.template · first in af37137ef · v3.1.0 v3.1.1 v3.2.0 v3.2.1
  '23878939496efb44370533d344366fed0ed343a53d6f6707c312112ffa895a15', // platform-configs/copilot-instructions.template · first in af37137ef · v3.1.0 v3.1.1 v3.2.0 v3.2.1
  '2daeeb0d8e78a04849432e82298745350b8eaa38451c0c098c5987fc0da165e6', // platform-configs/cursor.mdc.template · first in af37137ef · v3.1.0 v3.1.1 v3.2.0 v3.2.1
  '631dd5b84c4479a7e06f6b5051a5fc6f9b25b50aca435a5ec42e9b4a98514250', // platform-configs/windsurf.md.template · first in af37137ef · v3.1.0 v3.1.1 v3.2.0 v3.2.1
  '60a971e78ab74d5981307c519a025bddc289b58929e0cd1d6ab716e9a367b597', // platform-configs/clinerules.template · first in f2de93883 · v3.0.0 v3.0.1 v3.1.0 v3.1.1
  '52379145ae4c890a891a89ce4d0089499a87681be435f292ab343c9755f1f972', // platform-configs/copilot-instructions.template · first in f2de93883 · v3.0.0 v3.0.1 v3.1.0 v3.1.1
  'd661b61d256a05ee0ec109836c195bd9c7dc29eb5370c7b5d5d8048699fb500c', // platform-configs/cursor.mdc.template · first in f2de93883 · v3.0.0 v3.0.1 v3.1.0 v3.1.1
  '63204db6a49be1ed1cb4cea4baae825abeadccf0ebf80620c5aabc17e9b10ca9', // platform-configs/windsurf.md.template · first in f2de93883 · v3.0.0 v3.0.1 v3.1.0 v3.1.1
  '4f2e69b629dbef82c9d9d0acd75f5703f981456db7e81fd5ab2a198652fb00f3', // platform-configs/clinerules.template · first in 5e89732d5 · v2.7.0 v2.7.1 v2.8.0 v3.0.0
  'fa08ffe8500070d35bad610058d2d554890eb390ae7ab953b9ac7b094486b0f7', // platform-configs/copilot-instructions.template · first in 5e89732d5 · v2.7.0 v2.7.1 v2.8.0 v3.0.0
  'fe7eef23d9486bbf5cb2b85a17ddce29dc248d59ed8c3a75bf08d0962644278c', // platform-configs/cursor.mdc.template · first in 5e89732d5 · v2.7.0 v2.7.1 v2.8.0 v3.0.0
  '5f609cbc73e184240bbfb61ef25e76a2e6da64cecb08e2600f185b2050f57ad4', // platform-configs/windsurf.md.template · first in 5e89732d5 · v2.7.0 v2.7.1 v2.8.0 v3.0.0
  '9819ae5a1aa9b846b64a362f945f49189dfdda08c21938f605d79f53821f9f12', // platform-configs/clinerules.template · first in 91d92b02e · v2.5.0 v2.6.0 v2.6.1 v2.7.0
  '2f11d94365d168a4ae6cc836a49bfd91e6bf503caa22e90542b2696bf2f4a3d8', // platform-configs/copilot-instructions.template · first in 91d92b02e · v2.5.0 v2.6.0 v2.6.1 v2.7.0
  'a1f599cca35883c561b6f98b4ed0d3ac6df880152f0405ae61756b30c1fdccab', // platform-configs/cursor.mdc.template · first in 91d92b02e · v2.5.0 v2.6.0 v2.6.1 v2.7.0
  '43b786946f008ed274b4cf0dfc4338d646002b4512607e46384998411fddd665', // platform-configs/windsurf.md.template · first in 91d92b02e · v2.5.0 v2.6.0 v2.6.1 v2.7.0
  'f90d57845a218c3c245779d0580bc594ca91102428a935a3b4c2d70f3cf821c4', // platform-configs/clinerules.template · first in b3f2b1c77 · v2.4.0 v2.5.0 v2.6.0 v2.6.1
  '43331d1a797b67bb5d7f015ccb98f78ec46c1831ed1f8aeaa50fa4af4a430e0e', // platform-configs/copilot-instructions.template · first in b3f2b1c77 · v2.4.0 v2.5.0 v2.6.0 v2.6.1
  '047a25c945390da4fd3cfb72c34e4abd566a99450260b8905dac41f8a82331b3', // platform-configs/cursor.mdc.template · first in b3f2b1c77 · v2.4.0 v2.5.0 v2.6.0 v2.6.1
  'b3c0eacf495cf51f441c8907a26d5d4d51395594a355706152e225415b9a2a45', // platform-configs/windsurf.md.template · first in b3f2b1c77 · v2.4.0 v2.5.0 v2.6.0 v2.6.1
  'e854dcbd37e89b422bdd01a9080b8ef6a498bc1da786a691300c015691e4eebf', // platform-configs/clinerules.template · first in 112b0cece · v2.0.0 v2.1.0 v2.2.0 v2.2.1
  'd88efa9f17536e0da6ef05895ccb9b5b284bc623b278b9666e4a0fe8e0a269f1', // platform-configs/copilot-instructions.template · first in 112b0cece · v2.0.0 v2.1.0 v2.2.0 v2.2.1
  '83bf7a27e1eab5ac27db91b375371d37309f3c26cb7a3b8848edb509a7c6daa2', // platform-configs/cursor.mdc.template · first in 112b0cece · v2.0.0 v2.1.0 v2.2.0 v2.2.1
]);

export const LIST_SIZE = WRITTEN.size;

// The form that is hashed: every blank taken out (a formatter moves blanks), and a run of three or more dashes read as three.
const formOf = (block) => String(block).replace(/\s+/g, '').replace(/-{3,}/g, '---');
// A block with nothing between its markers is the two markers joined, in the same form.
const EMPTY = [formOf('# COALMINE:START# COALMINE:END'), formOf('<!-- COALMINE:START --><!-- COALMINE:END -->')];

export function isCoalMineBlock(block) {
  const f = formOf(block);
  return EMPTY.includes(f) || WRITTEN.has(createHash('sha256').update(f).digest('hex'));
}
