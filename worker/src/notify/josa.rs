//! 이름 뒤 조사를 받침에 맞춘다. 웹 `web/src/josa.ts`와 같은 규칙이다.
//! 읽는 소리를 정할 수 없으면 "이(가)"처럼 둘 다 적는다.

#[derive(Clone, Copy, PartialEq, Debug)]
enum Final {
    None,
    Rieul,
    Other,
    Unknown,
}

#[derive(Clone, Copy)]
pub(crate) enum Pair {
    IGa,
    EulReul,
}

/// 영문 글자를 하나씩 읽을 때 끝소리: L(엘)·R(알)은 ㄹ, M(엠)·N(엔)은 받침, 나머지는 받침 없음.
fn letter_final(c: char) -> Final {
    match c {
        'L' | 'R' => Final::Rieul,
        'M' | 'N' => Final::Other,
        _ => Final::None,
    }
}

/// 숫자를 한국어로 읽을 때 끝소리. 끝자리가 0이면 영·십·백·천·만 모두 ㄹ이 아닌 받침이다.
fn number_final(digits: &str) -> Final {
    match digits.chars().last() {
        Some('0') | None => Final::Other,
        Some('1' | '7' | '8') => Final::Rieul,
        Some('3' | '6') => Final::Other,
        Some(_) => Final::None,
    }
}

/// 소문자 단어는 끝소리가 분명한 경우만 고른다. 묵음 e(home·phone·google)처럼 끝 글자로
/// 소리를 정할 수 없는 단어는 모른다고 돌려준다.
fn word_final(token: &str) -> Final {
    let last = token.chars().last().unwrap_or(' ');
    if last.is_ascii_uppercase() && !token.chars().any(|c| c.is_ascii_lowercase()) {
        return letter_final(last);
    }
    let lower = token.to_ascii_lowercase();
    if lower.ends_with("ng") || lower.ends_with('n') || lower.ends_with('m') {
        Final::Other
    } else if lower.ends_with('l') {
        Final::Rieul
    } else if lower.ends_with(['a', 'i', 'o', 'u', 'y']) {
        Final::None
    } else {
        Final::Unknown
    }
}

fn final_sound(word: &str) -> Final {
    let syllable = |c: char| ('가'..='힣').contains(&c);
    let Some((end, last)) = word
        .char_indices()
        .rev()
        .find(|&(_, c)| syllable(c) || c.is_ascii_alphanumeric())
    else {
        return Final::Unknown;
    };
    if syllable(last) {
        return match (last as u32 - '가' as u32) % 28 {
            0 => Final::None,
            8 => Final::Rieul,
            _ => Final::Other,
        };
    }
    let head = &word[..end + last.len_utf8()];
    if last.is_ascii_digit() {
        let start = head.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        return number_final(&head[start..]);
    }
    let start = head
        .trim_end_matches(|c: char| c.is_ascii_alphabetic())
        .len();
    word_final(&head[start..])
}

/// 이름 뒤에 받침에 맞는 조사를 붙여 돌려준다. 예: `josa("장소 목록 보기", Pair::IGa)` → "장소 목록 보기가"
pub(crate) fn josa(word: &str, pair: Pair) -> String {
    let (with_final, without_final, both) = match pair {
        Pair::IGa => ("이", "가", "이(가)"),
        Pair::EulReul => ("을", "를", "을(를)"),
    };
    let particle = match final_sound(word) {
        Final::Unknown => both,
        Final::None => without_final,
        Final::Rieul | Final::Other => with_final,
    };
    format!("{word}{particle}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_web_rules() {
        for (word, pair, expected) in [
            ("장소 목록 보기", Pair::IGa, "장소 목록 보기가"),
            ("로그인", Pair::IGa, "로그인이"),
            ("결제", Pair::EulReul, "결제를"),
            ("API", Pair::IGa, "API가"),
            ("HTML", Pair::IGa, "HTML이"),
            ("결제 API", Pair::EulReul, "결제 API를"),
            ("login", Pair::IGa, "login이"),
            ("setting", Pair::IGa, "setting이"),
            ("signup menu", Pair::IGa, "signup menu가"),
            ("checkout", Pair::IGa, "checkout이(가)"),
            ("단계 2", Pair::IGa, "단계 2가"),
            ("단계 3", Pair::IGa, "단계 3이"),
            ("1000", Pair::IGa, "1000이"),
            ("목록 (새)", Pair::IGa, "목록 (새)가"),
            ("결제 (v2)", Pair::IGa, "결제 (v2)가"),
            ("…", Pair::IGa, "…이(가)"),
            ("", Pair::IGa, "이(가)"),
        ] {
            assert_eq!(josa(word, pair), expected, "{word}");
        }
    }

    #[test]
    fn silent_e_words_get_both_particles() {
        let words = "home time type phone online iPhone profile mobile google";
        for word in words.split_whitespace() {
            assert_eq!(josa(word, Pair::IGa), format!("{word}이(가)"));
        }
    }

    #[test]
    fn six_digit_codes_follow_the_last_digit() {
        for (code, expected) in [
            (123_450, "123450을"),
            (12, "000012를"),
            (4, "000004를"),
            (5, "000005를"),
            (9, "000009를"),
            (1, "000001을"),
            (3, "000003을"),
            (0, "000000을"),
        ] {
            assert_eq!(josa(&format!("{code:06}"), Pair::EulReul), expected);
        }
    }
}
