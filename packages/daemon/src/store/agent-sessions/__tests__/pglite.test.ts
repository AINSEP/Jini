import {sqlSessionContract} from './sql-contract.js';
import {pgliteFixture} from './fixtures.js';
import {createAgentSessionStoreForKernel} from '../sql/kernel.js';

sqlSessionContract(pgliteFixture,(input)=>createAgentSessionStoreForKernel(input));
