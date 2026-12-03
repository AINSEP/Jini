import { readFile } from 'node:fs/promises';
import type { BrowserAnalyticsContribution } from '@jini-ai/core/contracts/observability';
import { forwardCollectorEvent, POSTHOG_BROWSER_VERSION, SDK_FILE, validatePostHogBrowserConfig } from './consent.js';
import { postHogBrowserAttributes, postHogRouteTemplate } from './consent-adapter.js';

// Planned retirement (P4): this bridge goes with the old consent engine; consent.ts keeps the shared pieces.
const BROWSER_PATH = '/_jini/browser-analytics/posthog';

/** Browser settings contain only the project's publishable ingestion token, never personal API keys.
 * A fresh named SDK instance on mode change avoids retaining a full-mode identity in cookieless
 * events. Retired clients lose persistence and replay before the replacement starts. O(1) per change.
 */
export function postHogBrowserContribution(required: {
  apiKey: string; host: string; sessionReplay: boolean; surface: 'site' | 'admin';
  attributes: Readonly<Record<string, string>>;
  routeTemplate?: string;
}, { request = fetch, loadAsset = () => readFile(new URL(`./${SDK_FILE}`, import.meta.url), 'utf8') }: { request?: typeof fetch; loadAsset?: () => Promise<string> } = {}): BrowserAnalyticsContribution {
  // This is also a callable adapter boundary: never serialize unvalidated credentials.
  validatePostHogBrowserConfig(required);
  const attributes = postHogBrowserAttributes({ attributes: required.attributes });
  const base = `${BROWSER_PATH}/${required.surface}`;
  const sdk = `${base}/sdk-${POSTHOG_BROWSER_VERSION}.js`;
  const routeTemplate = postHogRouteTemplate({ routeTemplate: required.routeTemplate, fallback: required.surface === 'admin' ? '/admin' : '/' });
  const config = JSON.stringify({ ...required, host: base, attributes, sdk, routeTemplate }).replace(/</g, '\\u003c');
  return {
    supportsStatic: false,
    supportsLiveConsent: true,
    origins: [],
    http: { path: base, handle: async ({ method, path, body, contentType }) => {
      if (method === 'GET' && path === `/sdk-${POSTHOG_BROWSER_VERSION}.js`) {
        return { status: 200, body: await loadAsset(), contentType: 'text/javascript; charset=utf-8', cacheControl: 'public, max-age=31536000, immutable' };
      }
      if (method !== 'POST') return { status: 404, body: '' };
      return forwardCollectorEvent({ host: required.host, path, body, contentType }, { request });
    } },
    source: postHogEventSanitizers(config) + postHogPersistenceRetirement() + postHogEventAdmission() + postHogClientStartup() + postHogConsentTransition(),
  };
}

function postHogEventSanitizers(config: string): string {
  return `function(options){
      var config=${config}, current='pending', client=null, loading=null, generation=0;
      function retire(){
        if(!client)return;
        client.stopSessionRecording();
        // Disable persistence first: the SDK removes its previously stored cookie/localStorage.
        // Request batching is disabled, so an unsent full-mode batch cannot survive withdrawal.
        // before_send also rejects subsequent events from the retired instance's listeners.
        client.set_config({disable_persistence:true,autocapture:false,capture_pageview:false,disable_session_recording:true,before_send:function(){return null;}});
        client=null;
      }
      function maskedChain(chain){
        // Only structural selectors survive; authored ids/classes/attributes/text can hold PII.
        return chain.split(';').slice(0,32).map(function(element){
          var tag=/^[a-z][a-z0-9-]*/i.exec(element);
          var position=/:nth-(?:child|of-type)\\([0-9]+\\)/g;
          return tag?tag[0]+(element.match(position)||[]).join(''):'';
        }).filter(Boolean).join(';');
      }
      function maskedElements(elements){
        return elements.slice(0,32).filter(function(element){return element&&/^[a-z][a-z0-9-]*$/i.test(element.tag_name||'');}).map(function(element){
          var safe={tag_name:element.tag_name};
          ['nth_child','nth_of_type'].forEach(function(key){if(Number.isInteger(element[key])&&element[key]>0)safe[key]=element[key];});
          return safe;
        });
      }
`;
}

function postHogPersistenceRetirement(): string {
  return `      function clearPersistence(){
        // posthog-js stores a named persistence as 'ph_'+persistence_name (no suffix); the token
        // form is the SDK default for clients created before the named instance.
        var names=['ph_jini_'+config.surface+'_'+(config.attributes.site_id||'site'),'ph_'+config.apiKey+'_posthog'];
        // Previous pages may have granted before this page ever constructed an SDK instance.
        names.forEach(function(name){try{localStorage.removeItem(name);}catch(e){}});
        var domains=[null,location.hostname], parts=(location.hostname||'').split('.');
        for(var i=1;i<parts.length-1;i++)domains.push('.'+parts.slice(i).join('.'));
        names.forEach(function(name){domains.forEach(function(domain){
          document.cookie=name+'=; Max-Age=0; Path=/'+(domain?'; Domain='+domain:'');
        });});
      }
`;
}

function postHogEventAdmission(): string {
  return `      function fullProperties(event,props,safe){
        ['distinct_id','$device_id','$session_id','$window_id','$is_identified'].forEach(function(name){if(props[name]!==undefined)safe[name]=props[name];});
        safe.$pathname=config.routeTemplate;safe.$current_url=location.origin+safe.$pathname;
        safe.$host=location.hostname;
        if(typeof props.$elements_chain==='string')safe.$elements_chain=maskedChain(props.$elements_chain);
        if(Array.isArray(props.$elements))safe.$elements=maskedElements(props.$elements);
        if(event.event==='$identify')safe.$set={};
      }
      function safeEvent(event){
        if(current==='pending')return null;
        var props=event.properties||{}, safe={};
        // Autocapture DOM text, attributes, URLs, referrers and input values can contain PII.
        // Keep structural clicks and coarse metadata, never authored content or query strings.
        var names=['$event_type','$el_tag_name','$browser','$browser_version','$os','$device_type','$lib','$lib_version','$viewport_width','$viewport_height'];
        names.forEach(function(name){if(props[name]!==undefined)safe[name]=props[name];});
        safe.$process_person_profile=current==='full';
        if(current==='full')fullProperties(event,props,safe);
        else{
          safe.distinct_id='$posthog_cookieless';
          safe.$pathname=config.surface==='admin'?'/admin':'/';safe.$current_url=location.origin+safe.$pathname;
        }
        Object.assign(safe,config.attributes,{surface:config.surface});
        event.properties=safe;
        return event;
      }
`;
}

function postHogClientStartup(): string {
  return `      function start(sdk,mode,version){
        if(version!==generation||mode!==current)return;
        var full=mode==='full';
        var settings={
          api_host:config.host,cookieless_mode:'always',disable_compression:true,
          persistence:'memory',disable_persistence:true,
          persistence_name:'jini_'+config.surface+'_'+(config.attributes.site_id||'site'),
          request_batching:false,mask_all_element_attributes:true,mask_all_text:true,
          person_profiles:'never',autocapture:false,
          capture_pageview:'history_change',capture_pageleave:false,
          disable_session_recording:true,
          session_recording:{maskAllInputs:true,maskTextSelector:'*'},
          disable_surveys:true,advanced_disable_feature_flags:true,disable_web_experiments:true,
          capture_performance:false,capture_heatmaps:false,capture_dead_clicks:false,
          disable_external_dependency_loading:true,
          advanced_disable_flags:true,enable_recording_console_log:false,
          capture_exceptions:false,ip:false,before_send:safeEvent,
          loaded:function(instance){
            if(version!==generation)return;
            // identify(current anonymous ID) is a no-op in 1.260.2. A stable opaque prefix
            // performs the first identification and then reuses the persisted returning ID.
            if(full){var id=instance.get_distinct_id();instance.identify(id.indexOf('visitor:')===0?id:'visitor:'+id);}
          }
        };
        if(full)Object.assign(settings,{cookieless_mode:undefined,persistence:'localStorage+cookie',disable_persistence:false,
          person_profiles:'identified_only',autocapture:{capture_copied_text:false},
          disable_session_recording:!config.sessionReplay});
        client=sdk.init(config.apiKey,settings,'jini_browser_'+config.surface+'_'+version);
      }
`;
}

function postHogConsentTransition(): string {
  return `      return function(mode){
        if(mode===current)return;
        current=mode;generation+=1;
        retire();
        if(mode!=='full')clearPersistence();
        if(mode==='pending')return;
        var version=generation;
        // Dynamic import is owned by this plugin; the generic bridge never names a vendor.
        if(!loading){
          try{loading=(options&&options.loadSdk?options.loadSdk():import(config.sdk)).then(function(module){return module.default;});}
          catch(error){loading=Promise.reject(error);}
        }
        var load=loading;
        load.then(function(sdk){start(sdk,mode,version);}).catch(function(){
          if(loading===load)loading=null;
          if(version!==generation||current==='pending')return;
          var diagnostic={phase:'export',outcome:'failed',host:'same-origin',errorClass:'sdk-load'};
          try{
            if(options&&options.reportTelemetry)options.reportTelemetry(diagnostic);
            else console.warn('Analytics delivery failed.',diagnostic);
          }
          catch(error){/* The host diagnostic is best-effort. */}
        });
      };
    }`;
}
