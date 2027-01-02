const say = text => { document.querySelector("#notice").textContent = text; };

export const showDone = application => say(application.name + " 님, 신청됐어요.");
export const showFail = status => say("신청하지 못했어요. 잠시 뒤 다시 해 주세요. " + status);
