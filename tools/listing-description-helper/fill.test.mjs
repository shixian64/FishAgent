import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {fillDescription} from './fill.mjs';

test('fill only the explicitly selected matching official listing textarea; never submit',()=>{
  class Textarea {
    #v = 'old'; get value(){return this.#v} set value(v){this.#v=v}
    maxLength=40; name='description'; getClientRects(){return [{}]} getAttribute(){return null}
    events=[];dispatchEvent(e){this.events.push(e.type)}
  }
  function attempt(query='?itemId=123',patch={},origin='https://www.goofish.com/edit',field=new Textarea()){
    const draft={format:'fishagent-listing-description-v1',itemId:'123',text:'edited',base:'old',...patch};
    runInNewContext('('+fillDescription.toString()+')(draft)',{document:{activeElement:field},location:{href:origin+query},HTMLTextAreaElement:Textarea,draft,URL,Event});
    return field;
  }
  assert.equal(attempt().value,'edited');assert.deepEqual(attempt().events,['input','change']);
  for(const field of [attempt('?itemId=789'),attempt('?id=123&id=789'),attempt(undefined,{base:'stale'}),attempt(undefined,{},'https://example.test/edit'),attempt(undefined,{},'https://www.goofish.com/new'),attempt(undefined,{},undefined,Object.assign(new Textarea(),{name:'price'}))]) {
    assert.deepEqual(field.events,[]); assert.equal(field.value,'old');
  }
});
