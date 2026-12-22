'use strict';
// Describe the operation implemented by the adapter, never infer a proven
// gameplay effect from a discovered field name or a marketing label.
function usageDescription(option,{draft=false}={}){if(['scanner-numeric-v1','portable-numeric-v1','portable-numeric-v2'].includes(option?.implementation)){const session=option.implementation==='scanner-numeric-v1';return 'Holds the selected numeric field at the value you choose while enabled. Disable or Stop restores its captured original bytes when the same target remains valid. If the game changes it independently, cleanup stops rather than overwriting new game state. This does not refill a separate resource or bypass other action requirements. '+(session?'This private binding expires when its game session/object changes. ':'Uses a locator reviewed for this exact executable build. ')+'Check the intended gameplay effect separately.'+(draft?' Not tested yet.':'');}const kind=option?.research?.kind||option?.kind;let text;
 switch(kind){
 case 'vital':text='Prevents the researched resource from falling below the amount captured when enabled. It does not refill an empty resource. Restore a useful amount normally first, then enable; disable and enable again to capture a new baseline.';break;
 case 'drain':text='Prevents the researched value from rising above the amount captured when enabled. It does not remove an amount already present. Lower the value normally first if needed, then enable; disable and enable again to capture a new baseline.';break;
 case 'multiplier':text='Scales the original value captured when enabled: 1 = unchanged, 2 = double and 0.5 = half, within the allowed range. Enable after the relevant player or gameplay object has loaded. A changed value alone does not prove a visible gameplay effect.';break;
 case 'reduce':text='Scales the original value captured when enabled: 1 = unchanged, 0.5 = half and 0 = zero, within the allowed range. If this controls a resource cost, reducing it does not refill an empty resource or bypass separate action requirements. Load the relevant gameplay scene before enabling.';break;
 case 'bonus':text='Adds the amount you choose on top of the game’s own value while enabled (for example +5 walk speed). Disable to put the original value back.';break;case 'currency':text='Holds the researched numeric value at the amount you choose while enabled. This does not prove the value is spendable currency or that a transaction will accept it. Load the relevant player or gameplay object first and check the build-specific gameplay evidence.';break;
 case 'toggle':case 'flag':case 'mode':text='Applies the researched switch, flag or mode while enabled. Disable to restore the original setting. The discovered name does not establish its gameplay effect; load the relevant scene and check the build-specific gameplay evidence.';break;
 default:text='Research finding only. Its gameplay behavior, usage requirements and runtime adapter still need to be established before it can be presented as a working control.';
 }
 return text+(draft?' Not tested yet.':'');
}
module.exports={usageDescription};
