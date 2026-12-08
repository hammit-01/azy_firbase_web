"""
창고 재고 파이프라인 서비스 진입점 (크롤링/EDA/DB 업데이트 전용).
API 서버(웹사이트)는 run_api.py로 완전히 분리된 별도 프로세스에서 실행된다 —
파이프라인을 껐다 켜도 사이트는 계속 살아있어야 하기 때문.
실행: python run_service.py
"""
import sys
import os

# 프로젝트 루트를 Python 경로에 추가
sys.path.insert(0, os.path.dirname(__file__))

from pipeline.proc_lock import acquire

LOCK_FILE = os.path.join(os.path.dirname(__file__), "pipeline", ".service.lock")

from pipeline.scheduler import main


def _cleanup_leftover_chrome():
    """이전 파이프라인이 강제 종료·하루 마감으로 끝나며 남긴 헤드리스 크롬 정리(2026-12-08 — C: 용량이 0이 됨).
    atexit 정리는 정상 종료 때만 돌아서, 부모 python이 죽은 chromedriver(고아) 117개와 Temp의 크롬 임시
    프로필(scoped_dir*, 개당 ~150MB, 4.2GB)이 쌓였었다. 락을 잡은 직후라 지금 도는 다른 파이프라인은 없다."""
    import glob
    import shutil
    import subprocess
    import tempfile
    ps = ("$all=Get-CimInstance Win32_Process; $alive=@($all.ProcessId); "
          "$o=$all|?{$_.Name -eq 'chromedriver.exe' -and $alive -notcontains $_.ParentProcessId}; $ids=@($o.ProcessId); "
          "$all|?{$_.Name -eq 'chrome.exe' -and $ids -contains $_.ParentProcessId}|%{Stop-Process -Id $_.ProcessId -Force -EA 0}; "
          "$o|%{Stop-Process -Id $_.ProcessId -Force -EA 0}")
    try:
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], timeout=60, capture_output=True)
    except Exception:
        pass
    for d in glob.glob(os.path.join(tempfile.gettempdir(), "scoped_dir*")):
        shutil.rmtree(d, ignore_errors=True)  # 아직 쓰는 중(잠김)인 건 알아서 남는다


if __name__ == "__main__":
    acquire(LOCK_FILE, "파이프라인 프로세스")
    _cleanup_leftover_chrome()
    main()
