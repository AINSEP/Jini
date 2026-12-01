/** C2 unchanged pure helpers from the old public db/core surface. */
import { expect, it } from 'vitest';
import { parseJsonOrUndef, rows } from '../rows.js';
it('tolerates invalid JSON while retaining every valid JSON value',()=>{
  for(const value of [undefined,null,42,{},'', '{bad']) expect(parseJsonOrUndef({ s: value })).toBeUndefined();
  for(const value of [null,false,0,'',[],{nested:[1,'x']}]) expect(parseJsonOrUndef({ s: JSON.stringify(value) })).toEqual(value);
});
it('rows preserve object identity and positions without changing input',()=>{
  const object={x:1}, input=[object,null,false,undefined,[],1];
  const result=rows({ value: input });expect(result).toEqual([object,{},{},{},[],{}]);
  expect(result[0]).toBe(object);expect(result[4]).toBe(input[4]);expect(result[1]).not.toBe(result[2]);expect(input).toEqual([object,null,false,undefined,[],1]);
  const sparse: unknown[] = [];sparse.length=2;sparse[1]=object;
  const sparseResult=rows({ value: sparse });expect(sparseResult.length).toBe(2);expect(0 in sparseResult).toBe(false);expect(sparseResult[1]).toBe(object);
});
