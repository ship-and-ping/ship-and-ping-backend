import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { clearGithubCallback, saveGithubCallback, takeGithubState, type GithubApi } from "./github-api";
import { PageHead } from "./ui";
import { useToast } from "./Toast";

const messages: Record<string, string> = {
  not_allowed: "시험 기간이라 아직 연결할 수 없어요. 지금은 쉽앤핑 팀의 레포만 연결할 수 있어요.",
  other_account: "이 GitHub 설치는 다른 쉽앤핑 계정에 연결돼 있어요. 그 계정에서 연결을 끊거나 GitHub에서 설치를 지운 뒤 다시 설치해 주세요.",
  not_your_installation: "로그인한 GitHub 계정에서 이 설치를 확인하지 못했어요. 앱을 설치한 GitHub 계정으로 다시 시도해 주세요.",
  too_many_repos: "설치에 포함된 레포가 300개를 넘어요. GitHub에서 Only select repositories로 다시 설치해 주세요.",
  code_invalid: "GitHub 확인 시간이 지났어요. 앱 설정에서 GitHub에 설치하기를 다시 눌러 주세요.",
  login_required: "로그인이 끝나 연결하지 못했어요. 다시 로그인한 뒤 앱 설정에서 GitHub에 설치하기를 다시 눌러 주세요.",
  not_configured: "GitHub 연결이 아직 준비되지 않았어요. 잠시 뒤 다시 시도해 주세요.",
  state: "연결 요청을 확인할 수 없어요. 앱 설정에서 다시 시작해 주세요.",
  request: "조직 관리자의 설치 승인을 기다리고 있어요. 승인되면 앱 설정에서 다시 연결해 주세요.",
};
const fallback = "GitHub 연결을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.";

/** 로그아웃 상태로 콜백에 오면 code·state를 이 탭에 10분 맡기고 로그인으로 보낸다. 로그인 뒤 App이 이어 간다. */
export function GithubSetupLogin() {
  const { search } = useLocation();
  useState(() => saveGithubCallback(search));
  return <Navigate to="/login" replace />;
}

/**
 * GitHub 설치 콜백(Callback URL = {WEB_ORIGIN}/github/setup). 설치 중 사용자 인증을 켜 두어
 * code·installation_id·state가 함께 온다. state를 확인한 뒤 Worker가 설치 소유를 확인하고 저장한다(ADR 1.3).
 */
export function GithubSetup({ api, user }: { api?: GithubApi; user: string }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const showToast = useToast();
  const started = useRef(false);
  const [problem, setProblem] = useState("");
  const [app, setApp] = useState<string | null>(null);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const args = new URLSearchParams(search);
    // 주소창·기록·로그인 전 맡겨 둔 자리에 code가 남지 않게 바로 지운다.
    navigate("/github/setup", { replace: true });
    clearGithubCallback();
    if (!api) { setProblem(messages.not_configured); return; }
    // 설치를 시작한 쉽앤핑 사용자와 지금 로그인한 사용자가 같아야 한다(로그아웃 뒤 다른 사람이 이어 가는 것을 막는다).
    const target = takeGithubState(args.get("state"), user);
    setApp(target);
    if (!target) { setProblem(messages.state); return; }
    const code = args.get("code"), installation = args.get("installation_id");
    if (args.get("setup_action") === "request" && !installation) { setProblem(messages.request); return; }
    if (!code || !installation) { setProblem(messages.state); return; }
    api.link(code, installation).then(() => {
      showToast({ kind: "success", title: "GitHub 설치를 연결했어요.", detail: "조사할 레포를 골라 주세요." });
      navigate("/apps/" + encodeURIComponent(target) + "/settings#ai-github", { replace: true });
    }).catch((error: unknown) => {
      const key = error instanceof Error ? error.message : "";
      setProblem(messages[key] ?? fallback);
    });
  }, [api, navigate, search, showToast, user]);
  return <div className="sp-page narrow">
    <PageHead title="GitHub 연결" trail={[["GitHub 연결"]]} />
    {problem ? <div role="alert">
      <p>{problem}</p>
      <Link to={app ? "/apps/" + encodeURIComponent(app) + "/settings#ai-github" : "/apps"}>{app ? "앱 설정으로 돌아가기" : "내 앱으로 가기"}</Link>
    </div> : <p role="status">GitHub 설치를 확인하는 중</p>}
  </div>;
}
