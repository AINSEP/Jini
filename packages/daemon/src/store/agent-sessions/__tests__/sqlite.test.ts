import {sqlSessionContract} from './sql-contract.js';
import {sqliteFixture} from './fixtures.js';
import {createAgentSessionStoreForKernel} from '../kernel.js';

sqlSessionContract(sqliteFixture,(input)=>createAgentSessionStoreForKernel(input));
