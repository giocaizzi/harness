// oh-my-pi's entry for hud (plugins/hud/package.json): adapters/omp.mjs with the host's active agent directory. OMP
// resolves this package import for its extensions only, and node cannot load this file, so the tests take adapters/omp.mjs.
import { getAgentDir } from '@oh-my-pi/pi-coding-agent'
import ompHudExtension from '../adapters/omp.mjs'

export default (api) => ompHudExtension(api, { agentDir: getAgentDir() })
