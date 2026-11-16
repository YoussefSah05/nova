use super::*;
use crate::model_runtime::RuntimeCancellation;
use std::time::Duration;

async fn wait_for_queue(controller: &AdmissionController, wanted: usize) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while controller.snapshot().queued_work != wanted {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("expected waiters to enter the admission queue");
}

#[tokio::test]
async fn playback_blocks_background_but_keeps_interactive_work_available() {
    let controller = Arc::new(AdmissionController::default());
    let playback = controller.playback_started();
    let cancel = RuntimeCancellation::default();
    let background_controller = controller.clone();
    let background = tokio::spawn(async move {
        background_controller
            .admit(ComputeUnit::Cpu, WorkClass::Background, None, &cancel)
            .await
    });
    wait_for_queue(&controller, 1).await;

    let interactive = tokio::time::timeout(
        Duration::from_secs(2),
        controller.admit(
            ComputeUnit::Cpu,
            WorkClass::Interactive,
            None,
            &RuntimeCancellation::default(),
        ),
    )
    .await
    .expect("interactive search must remain available during playback")
    .unwrap();
    assert_eq!(
        controller.snapshot().active_work_class,
        Some(WorkClass::Interactive)
    );
    drop(interactive);
    assert!(!background.is_finished());

    drop(playback);
    let permit = tokio::time::timeout(Duration::from_secs(2), background)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        controller.snapshot().active_work_class,
        Some(WorkClass::Background)
    );
    drop(permit);
}

#[tokio::test]
async fn higher_priority_waiter_runs_before_background_work() {
    let controller = Arc::new(AdmissionController::default());
    let held = controller
        .admit(
            ComputeUnit::Cpu,
            WorkClass::Maintenance,
            None,
            &RuntimeCancellation::default(),
        )
        .await
        .unwrap();

    let background_controller = controller.clone();
    let background = tokio::spawn(async move {
        background_controller
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Background,
                None,
                &RuntimeCancellation::default(),
            )
            .await
    });
    wait_for_queue(&controller, 1).await;

    let interactive_controller = controller.clone();
    let interactive = tokio::spawn(async move {
        interactive_controller
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Interactive,
                None,
                &RuntimeCancellation::default(),
            )
            .await
    });
    wait_for_queue(&controller, 2).await;
    drop(held);

    let interactive_permit = tokio::time::timeout(Duration::from_secs(2), interactive)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        controller.snapshot().active_work_class,
        Some(WorkClass::Interactive)
    );
    drop(interactive_permit);
    let background_permit = tokio::time::timeout(Duration::from_secs(2), background)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        controller.snapshot().active_work_class,
        Some(WorkClass::Background)
    );
    drop(background_permit);
}

#[tokio::test]
async fn waiters_with_equal_priority_are_admitted_fifo() {
    let controller = Arc::new(AdmissionController::default());
    let held = controller
        .admit(
            ComputeUnit::Cpu,
            WorkClass::Maintenance,
            None,
            &RuntimeCancellation::default(),
        )
        .await
        .unwrap();
    let (first_started, first_rx) = tokio::sync::oneshot::channel();
    let (first_release, first_wait) = tokio::sync::oneshot::channel();
    let first_controller = controller.clone();
    let first = tokio::spawn(async move {
        let permit = first_controller
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Explicit,
                None,
                &RuntimeCancellation::default(),
            )
            .await
            .unwrap();
        first_started.send(()).unwrap();
        let _ = first_wait.await;
        drop(permit);
    });
    wait_for_queue(&controller, 1).await;

    let (second_started, mut second_rx) = tokio::sync::oneshot::channel();
    let second_controller = controller.clone();
    let second = tokio::spawn(async move {
        let _permit = second_controller
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Explicit,
                None,
                &RuntimeCancellation::default(),
            )
            .await
            .unwrap();
        second_started.send(()).unwrap();
    });
    wait_for_queue(&controller, 2).await;
    drop(held);

    tokio::time::timeout(Duration::from_secs(2), first_rx)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        second_rx.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    first_release.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(2), second_rx)
        .await
        .unwrap()
        .unwrap();
    first.await.unwrap();
    second.await.unwrap();
}

#[tokio::test]
async fn cancelled_waiter_is_removed_and_playback_end_resumes_queue() {
    let controller = Arc::new(AdmissionController::default());
    let playback = controller.playback_started();
    let cancellation = RuntimeCancellation::default();
    let token = cancellation.clone();
    let waiting_controller = controller.clone();
    let waiting = tokio::spawn(async move {
        waiting_controller
            .admit(ComputeUnit::Cpu, WorkClass::Metadata, None, &token)
            .await
    });
    wait_for_queue(&controller, 1).await;
    cancellation.cancel();
    assert!(waiting.await.unwrap().is_err());
    assert_eq!(controller.snapshot().queued_work, 0);

    let resume_controller = controller.clone();
    let resume = tokio::spawn(async move {
        resume_controller
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Maintenance,
                None,
                &RuntimeCancellation::default(),
            )
            .await
    });
    wait_for_queue(&controller, 1).await;
    drop(playback);
    let permit = tokio::time::timeout(Duration::from_secs(2), resume)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(controller.snapshot().playback_sessions, 0);
    drop(permit);
}

#[tokio::test]
async fn active_playback_guards_are_reference_counted() {
    let controller = Arc::new(AdmissionController::default());
    let first = controller.playback_started();
    let second = controller.playback_started();
    assert_eq!(controller.snapshot().playback_sessions, 2);
    drop(first);
    assert_eq!(controller.snapshot().playback_sessions, 1);
    drop(second);
    assert_eq!(controller.snapshot().playback_sessions, 0);
}

const DEADLINE: Duration = Duration::from_secs(5);

async fn until(controller: &AdmissionController, check: impl Fn(AdmissionSnapshot) -> bool) {
    tokio::time::timeout(DEADLINE, async {
        while !check(controller.snapshot()) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("governor state not reached");
}

type Granted = tokio::sync::mpsc::UnboundedSender<(WorkClass, AdmissionPermit)>;

fn spawn_model_waiter(controller: &Arc<AdmissionController>, class: WorkClass, granted: &Granted) {
    let controller = Arc::clone(controller);
    let granted = granted.clone();
    tokio::spawn(async move {
        let permit = controller
            .admit(
                ComputeUnit::Cpu,
                class,
                None,
                &RuntimeCancellation::default(),
            )
            .await
            .unwrap();
        let _ = granted.send((class, permit));
    });
}

#[test]
fn priority_tiers_follow_the_master_plan_order() {
    let tiers: Vec<u8> = WorkClass::ALL.iter().map(|c| c.tier()).collect();
    assert_eq!(tiers, [2, 3, 4, 5, 6, 7], "tier 1 is playback itself");
    let during_playback: Vec<_> = WorkClass::ALL
        .into_iter()
        .filter(|c| c.allowed_during_playback())
        .collect();
    assert_eq!(
        during_playback,
        [
            WorkClass::Realtime,
            WorkClass::Interactive,
            WorkClass::Explicit
        ]
    );
    let may_exceed: Vec<_> = WorkClass::ALL
        .into_iter()
        .filter(|c| c.may_exceed_residency())
        .collect();
    assert_eq!(may_exceed, [WorkClass::Realtime, WorkClass::Interactive]);
}

#[tokio::test]
async fn queued_work_is_granted_in_strict_priority_order() {
    let controller = Arc::new(AdmissionController::default());
    let held = controller
        .admit(
            ComputeUnit::Cpu,
            WorkClass::Maintenance,
            None,
            &RuntimeCancellation::default(),
        )
        .await
        .unwrap();
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    // Enqueue lowest priority first so FIFO alone would produce the reverse.
    for (queued, class) in WorkClass::ALL.into_iter().rev().enumerate() {
        spawn_model_waiter(&controller, class, &granted);
        wait_for_queue(&controller, queued + 1).await;
    }
    drop(held);
    let mut order = Vec::new();
    for _ in WorkClass::ALL {
        let (class, permit) = tokio::time::timeout(DEADLINE, grants.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(controller.snapshot().active_work_class, Some(class));
        order.push(class);
        drop(permit);
    }
    assert_eq!(order, WorkClass::ALL);
}

#[tokio::test]
async fn aging_bounds_starvation_without_overtaking_realtime() {
    let controller = Arc::new(AdmissionController::default());
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    let mut permit = controller
        .admit(
            ComputeUnit::Cpu,
            WorkClass::Interactive,
            None,
            &RuntimeCancellation::default(),
        )
        .await
        .unwrap();
    spawn_model_waiter(&controller, WorkClass::Maintenance, &granted);
    wait_for_queue(&controller, 1).await;

    // A continuous stream of interactive work: one new request per grant.
    let mut interactive_grants = 0;
    loop {
        spawn_model_waiter(&controller, WorkClass::Interactive, &granted);
        wait_for_queue(&controller, 2).await;
        if interactive_grants == AGING_LIMIT {
            // Maintenance is now aged; realtime must still come first.
            spawn_model_waiter(&controller, WorkClass::Realtime, &granted);
            wait_for_queue(&controller, 3).await;
        }
        drop(permit);
        let (class, next) = tokio::time::timeout(DEADLINE, grants.recv())
            .await
            .unwrap()
            .unwrap();
        permit = next;
        match class {
            WorkClass::Interactive => interactive_grants += 1,
            WorkClass::Realtime => {
                assert_eq!(interactive_grants, AGING_LIMIT);
                drop(permit);
                let (class, next) = tokio::time::timeout(DEADLINE, grants.recv())
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(class, WorkClass::Maintenance, "aged waiter is next");
                permit = next;
                break;
            }
            other => panic!("unexpected grant before realtime: {other:?}"),
        }
        assert!(interactive_grants <= AGING_LIMIT, "maintenance starved");
    }
    drop(permit);
    // The remaining interactive waiter still runs: nothing is lost.
    let (class, last) = tokio::time::timeout(DEADLINE, grants.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(class, WorkClass::Interactive);
    drop(last);
    until(&controller, |s| {
        s.queued_work == 0 && s.active_work_class.is_none()
    })
    .await;
}

#[tokio::test]
async fn job_lane_is_bounded_and_independent_of_the_model_lane() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::DEFAULT));
    let cancel = RuntimeCancellation::default();
    let first = controller
        .acquire_job_slot(WorkClass::Explicit, &cancel)
        .await
        .unwrap();
    let second = controller
        .acquire_job_slot(WorkClass::Metadata, &cancel)
        .await
        .unwrap();
    // A running job never blocks model inference.
    let model = tokio::time::timeout(
        DEADLINE,
        controller.admit(ComputeUnit::Cpu, WorkClass::Background, None, &cancel),
    )
    .await
    .expect("model lane is separate")
    .unwrap();
    let third_controller = Arc::clone(&controller);
    let third = tokio::spawn(async move {
        third_controller
            .acquire_job_slot(WorkClass::Maintenance, &RuntimeCancellation::default())
            .await
    });
    until(&controller, |s| s.queued_jobs == 1).await;
    let snapshot = controller.snapshot();
    assert_eq!(snapshot.active_jobs, 2);
    assert_eq!(snapshot.budget.job_slots, 2);
    assert!(!third.is_finished());
    drop(second);
    let third = tokio::time::timeout(DEADLINE, third)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(third.class(), WorkClass::Maintenance);
    drop((first, third, model));
    until(&controller, |s| {
        s.active_jobs == 0 && s.active_work_class.is_none()
    })
    .await;
}

#[tokio::test]
async fn low_resource_budget_admits_one_job_and_cancelled_waiters_leave_no_state() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let held = controller
        .acquire_job_slot(WorkClass::Explicit, &RuntimeCancellation::default())
        .await
        .unwrap();
    let cancel = RuntimeCancellation::default();
    let token = cancel.clone();
    let waiting_controller = Arc::clone(&controller);
    let waiting = tokio::spawn(async move {
        waiting_controller
            .acquire_job_slot(WorkClass::Explicit, &token)
            .await
    });
    until(&controller, |s| s.queued_jobs == 1).await;
    cancel.cancel();
    assert!(waiting.await.unwrap().is_err());
    until(&controller, |s| s.queued_jobs == 0 && s.active_jobs == 1).await;
    drop(held);
    until(&controller, |s| s.active_jobs == 0).await;
}

#[tokio::test]
async fn a_slot_yielding_to_peers_gives_way_to_an_equal_job_but_not_a_lower_one() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let cancel = RuntimeCancellation::default();
    let mut slot = controller
        .acquire_job_slot(WorkClass::Explicit, &cancel)
        .await
        .unwrap()
        .yielding_to_peers();

    let lower_controller = Arc::clone(&controller);
    let lower = tokio::spawn(async move {
        lower_controller
            .acquire_job_slot(WorkClass::Metadata, &RuntimeCancellation::default())
            .await
    });
    until(&controller, |s| s.queued_jobs == 1).await;
    assert!(!slot.must_yield(), "a lower class still waits");

    let (peer_started, peer_running) = tokio::sync::oneshot::channel();
    let (finish_peer, peer_finish) = tokio::sync::oneshot::channel::<()>();
    let peer_controller = Arc::clone(&controller);
    let peer = tokio::spawn(async move {
        let slot = peer_controller
            .acquire_job_slot(WorkClass::Explicit, &RuntimeCancellation::default())
            .await
            .unwrap();
        peer_started.send(()).unwrap();
        peer_finish.await.unwrap();
        drop(slot);
    });
    until(&controller, |s| s.queued_jobs == 2).await;
    assert!(slot.must_yield(), "an equal class takes the slot");
    let resumed = tokio::spawn(async move {
        slot.checkpoint(&RuntimeCancellation::default())
            .await
            .map(|_| slot)
    });
    tokio::time::timeout(DEADLINE, peer_running)
        .await
        .unwrap()
        .unwrap();
    finish_peer.send(()).unwrap();
    peer.await.unwrap();
    // The long job gets its slot back before the lower class.
    let slot = tokio::time::timeout(DEADLINE, resumed)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!lower.is_finished());
    drop(slot);
    drop(lower.await.unwrap().unwrap());
}

#[tokio::test]
async fn checkpoint_yields_only_to_higher_priority_or_playback() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let cancel = RuntimeCancellation::default();
    let mut slot = controller
        .acquire_job_slot(WorkClass::Metadata, &cancel)
        .await
        .unwrap();
    assert!(!slot.must_yield());

    // Equal or lower priority waiters do not preempt.
    let lower_controller = Arc::clone(&controller);
    let lower = tokio::spawn(async move {
        lower_controller
            .acquire_job_slot(WorkClass::Maintenance, &RuntimeCancellation::default())
            .await
    });
    until(&controller, |s| s.queued_jobs == 1).await;
    assert!(!slot.must_yield());
    slot.checkpoint(&cancel).await.unwrap();
    assert_eq!(controller.snapshot().active_jobs, 1);

    // A higher-priority waiter takes the slot at the next checkpoint.
    let (higher_started, higher_running) = tokio::sync::oneshot::channel();
    let (finish_higher, higher_finish) = tokio::sync::oneshot::channel::<()>();
    let higher_controller = Arc::clone(&controller);
    let higher = tokio::spawn(async move {
        let slot = higher_controller
            .acquire_job_slot(WorkClass::Explicit, &RuntimeCancellation::default())
            .await
            .unwrap();
        higher_started.send(()).unwrap();
        higher_finish.await.unwrap();
        drop(slot);
    });
    until(&controller, |s| s.queued_jobs == 2).await;
    assert!(slot.must_yield());
    let resumed = tokio::spawn(async move {
        slot.checkpoint(&RuntimeCancellation::default())
            .await
            .map(|_| slot)
    });
    tokio::time::timeout(DEADLINE, higher_running)
        .await
        .unwrap()
        .unwrap();
    assert!(!resumed.is_finished());
    finish_higher.send(()).unwrap();
    higher.await.unwrap();
    // Metadata outranks the earlier maintenance waiter when the slot frees.
    let mut slot = tokio::time::timeout(DEADLINE, resumed)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!lower.is_finished());

    // Playback suspends metadata at its next checkpoint, then resumes it.
    let playback = controller.playback_started();
    assert!(slot.must_yield());
    let resumed = tokio::spawn(async move {
        slot.checkpoint(&RuntimeCancellation::default())
            .await
            .map(|_| slot)
    });
    // Maintenance is suspended too, so nothing runs during playback.
    until(&controller, |s| s.active_jobs == 0 && s.suspended_work == 2).await;
    drop(playback);
    let slot = tokio::time::timeout(DEADLINE, resumed)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    drop(slot);
    tokio::time::timeout(DEADLINE, lower)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    until(&controller, |s| s.active_jobs == 0 && s.queued_jobs == 0).await;
}

#[tokio::test]
async fn checkpoint_observes_cancellation_and_releases_the_slot() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let cancel = RuntimeCancellation::default();
    let mut slot = controller
        .acquire_job_slot(WorkClass::Background, &cancel)
        .await
        .unwrap();
    cancel.cancel();
    assert!(slot.checkpoint(&cancel).await.is_err());
    assert_eq!(controller.snapshot().active_jobs, 0);
    // A cancelled job suspended during playback also returns promptly.
    let cancel = RuntimeCancellation::default();
    let mut slot = controller
        .acquire_job_slot(WorkClass::Background, &cancel)
        .await
        .unwrap();
    let _playback = controller.playback_started();
    let token = cancel.clone();
    let waiting = tokio::spawn(async move { slot.checkpoint(&token).await });
    until(&controller, |s| s.suspended_work == 1).await;
    cancel.cancel();
    assert!(tokio::time::timeout(DEADLINE, waiting)
        .await
        .unwrap()
        .unwrap()
        .is_err());
    until(&controller, |s| s.suspended_work == 0 && s.active_jobs == 0).await;
}

#[tokio::test]
async fn panicking_holders_release_permits_and_slots() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let panicking = Arc::clone(&controller);
    let result = tokio::spawn(async move {
        let _slot = panicking
            .acquire_job_slot(WorkClass::Metadata, &RuntimeCancellation::default())
            .await
            .unwrap();
        let _permit = panicking
            .admit(
                ComputeUnit::Cpu,
                WorkClass::Background,
                None,
                &RuntimeCancellation::default(),
            )
            .await
            .unwrap();
        panic!("synthetic failure while holding resources");
    })
    .await;
    assert!(result.is_err());
    let snapshot = controller.snapshot();
    assert_eq!(snapshot.active_jobs, 0);
    assert_eq!(snapshot.active_work_class, None);
    tokio::time::timeout(
        DEADLINE,
        controller.acquire_job_slot(WorkClass::Maintenance, &RuntimeCancellation::default()),
    )
    .await
    .expect("state not corrupted by the failed task")
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mixed_contention_with_playback_toggling_never_deadlocks() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::DEFAULT));
    let mut tasks = tokio::task::JoinSet::new();
    for i in 0..240usize {
        let controller = Arc::clone(&controller);
        let class = WorkClass::ALL[i % WorkClass::ALL.len()];
        tasks.spawn(async move {
            let cancel = RuntimeCancellation::default();
            if i % 3 == 0 {
                let mut slot = controller.acquire_job_slot(class, &cancel).await.unwrap();
                for _ in 0..3 {
                    tokio::task::yield_now().await;
                    slot.checkpoint(&cancel).await.unwrap();
                }
            } else if i % 11 == 0 {
                // Some waiters give up; they must leave no queued state.
                let cancel = RuntimeCancellation::default();
                cancel.cancel();
                assert!(controller
                    .admit(ComputeUnit::Cpu, class, None, &cancel)
                    .await
                    .is_err());
            } else {
                let _permit = controller
                    .admit(ComputeUnit::Cpu, class, None, &cancel)
                    .await
                    .unwrap();
                tokio::task::yield_now().await;
            }
        });
    }
    let toggler = {
        let controller = Arc::clone(&controller);
        tokio::spawn(async move {
            for _ in 0..50 {
                let guard = controller.playback_started();
                tokio::task::yield_now().await;
                drop(guard);
                tokio::task::yield_now().await;
            }
        })
    };
    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(result) = tasks.join_next().await {
            result.unwrap();
        }
    })
    .await
    .expect("governor deadlocked");
    toggler.await.unwrap();
    let snapshot = controller.snapshot();
    assert_eq!(snapshot.queued_work + snapshot.queued_jobs, 0);
    assert_eq!(snapshot.active_jobs, 0);
    assert_eq!(snapshot.active_work_class, None);
    assert_eq!(snapshot.playback_sessions, 0);
}

type Labelled = tokio::sync::mpsc::UnboundedSender<(&'static str, AdmissionPermit)>;

fn spawn_labelled(
    controller: &Arc<AdmissionController>,
    unit: ComputeUnit,
    class: WorkClass,
    due: Option<Instant>,
    label: &'static str,
    granted: &Labelled,
) {
    let controller = Arc::clone(controller);
    let granted = granted.clone();
    tokio::spawn(async move {
        let permit = controller
            .admit(unit, class, due, &RuntimeCancellation::default())
            .await
            .unwrap();
        let _ = granted.send((label, permit));
    });
}

async fn next_grant(
    grants: &mut tokio::sync::mpsc::UnboundedReceiver<(&'static str, AdmissionPermit)>,
) -> (&'static str, AdmissionPermit) {
    tokio::time::timeout(DEADLINE, grants.recv())
        .await
        .expect("a grant")
        .unwrap()
}

#[tokio::test]
async fn cpu_and_accelerator_work_run_together_and_each_lane_is_bounded() {
    let controller = Arc::new(AdmissionController::default());
    let cancel = RuntimeCancellation::default();
    // ASR holds the accelerator lane.
    let asr = controller
        .admit(ComputeUnit::Accel, WorkClass::Realtime, None, &cancel)
        .await
        .unwrap();
    // Translation still gets the CPU at once.
    let mt = tokio::time::timeout(
        Duration::from_secs(1),
        controller.admit(ComputeUnit::Cpu, WorkClass::Realtime, None, &cancel),
    )
    .await
    .expect("the CPU lane must not wait for the accelerator lane")
    .unwrap();
    assert_eq!(controller.snapshot().active_work, 2);
    // TTS shares the accelerator: it waits for ASR, not for translation.
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    spawn_labelled(
        &controller,
        ComputeUnit::Accel,
        WorkClass::Realtime,
        None,
        "tts",
        &granted,
    );
    wait_for_queue(&controller, 1).await;
    drop(mt);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        grants.try_recv().is_err(),
        "TTS must wait for the accelerator"
    );
    drop(asr);
    let (label, tts) = next_grant(&mut grants).await;
    assert_eq!(label, "tts");
    drop(tts);
}

#[tokio::test]
async fn the_earliest_deadline_goes_first_within_a_class() {
    let controller = Arc::new(AdmissionController::default());
    let cancel = RuntimeCancellation::default();
    let held = controller
        .admit(ComputeUnit::Cpu, WorkClass::Realtime, None, &cancel)
        .await
        .unwrap();
    let now = Instant::now();
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    // Queued latest-due first, so FIFO alone would give the reverse.
    for (queued, (label, secs)) in [("80s", 80), ("40s", 40), ("2s", 2)]
        .into_iter()
        .enumerate()
    {
        let due = Some(now + Duration::from_secs(secs));
        spawn_labelled(
            &controller,
            ComputeUnit::Cpu,
            WorkClass::Realtime,
            due,
            label,
            &granted,
        );
        wait_for_queue(&controller, queued + 1).await;
    }
    // Class still comes before deadline: interactive, though due now, waits.
    spawn_labelled(
        &controller,
        ComputeUnit::Cpu,
        WorkClass::Interactive,
        Some(now),
        "ui",
        &granted,
    );
    wait_for_queue(&controller, 4).await;
    drop(held);
    let mut order = Vec::new();
    for _ in 0..4 {
        let (label, permit) = next_grant(&mut grants).await;
        order.push(label);
        drop(permit);
    }
    assert_eq!(order, ["2s", "40s", "80s", "ui"]);
}

#[tokio::test]
async fn work_without_a_deadline_is_due_when_it_queued() {
    let controller = Arc::new(AdmissionController::default());
    let cancel = RuntimeCancellation::default();
    let held = controller
        .admit(ComputeUnit::Cpu, WorkClass::Realtime, None, &cancel)
        .await
        .unwrap();
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    spawn_labelled(
        &controller,
        ComputeUnit::Cpu,
        WorkClass::Realtime,
        None,
        "now",
        &granted,
    );
    wait_for_queue(&controller, 1).await;
    // Work due later does not overtake work that was due when it queued.
    let later = Some(Instant::now() + Duration::from_secs(30));
    spawn_labelled(
        &controller,
        ComputeUnit::Cpu,
        WorkClass::Realtime,
        later,
        "later",
        &granted,
    );
    wait_for_queue(&controller, 2).await;
    drop(held);
    let (first, permit) = next_grant(&mut grants).await;
    assert_eq!(first, "now");
    drop(permit);
    let (second, permit) = next_grant(&mut grants).await;
    assert_eq!(second, "later");
    drop(permit);
}

#[tokio::test]
async fn aging_still_bounds_starvation_when_every_newcomer_is_due_now() {
    let controller = Arc::new(AdmissionController::default());
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    let mut permit = controller
        .admit(
            ComputeUnit::Cpu,
            WorkClass::Interactive,
            None,
            &RuntimeCancellation::default(),
        )
        .await
        .unwrap();
    let far = Some(Instant::now() + Duration::from_secs(3600));
    spawn_labelled(
        &controller,
        ComputeUnit::Cpu,
        WorkClass::Maintenance,
        far,
        "maint",
        &granted,
    );
    wait_for_queue(&controller, 1).await;
    let mut interactive = 0;
    loop {
        let due = Some(Instant::now());
        spawn_labelled(
            &controller,
            ComputeUnit::Cpu,
            WorkClass::Interactive,
            due,
            "ui",
            &granted,
        );
        wait_for_queue(&controller, 2).await;
        drop(permit);
        let (label, next) = next_grant(&mut grants).await;
        permit = next;
        if label == "maint" {
            break;
        }
        interactive += 1;
        assert!(interactive <= AGING_LIMIT, "maintenance starved");
    }
    assert_eq!(interactive, AGING_LIMIT);
    drop(permit);
    let (_, last) = next_grant(&mut grants).await;
    drop(last);
}

#[test]
fn memory_pressure_holds_back_more_classes_the_worse_it_gets() {
    let allowed = |p: MemoryPressure| -> Vec<WorkClass> {
        WorkClass::ALL
            .into_iter()
            .filter(|c| c.allowed_under(p))
            .collect()
    };
    assert_eq!(allowed(MemoryPressure::Normal), WorkClass::ALL);
    assert_eq!(
        allowed(MemoryPressure::Warn),
        [
            WorkClass::Realtime,
            WorkClass::Interactive,
            WorkClass::Explicit,
            WorkClass::Metadata
        ]
    );
    assert_eq!(
        allowed(MemoryPressure::Critical),
        [
            WorkClass::Realtime,
            WorkClass::Interactive,
            WorkClass::Explicit
        ]
    );
}

#[tokio::test]
async fn memory_pressure_suspends_waiters_and_easing_resumes_them() {
    let controller = Arc::new(AdmissionController::default());
    let mut seen = controller.subscribe_memory_pressure();
    controller.set_memory_pressure(MemoryPressure::Critical);
    assert!(seen.has_changed().unwrap());
    assert_eq!(*seen.borrow_and_update(), MemoryPressure::Critical);
    let (granted, mut grants) = tokio::sync::mpsc::unbounded_channel();
    spawn_labelled(
        &controller,
        ComputeUnit::Cpu,
        WorkClass::Background,
        None,
        "bg",
        &granted,
    );
    spawn_labelled(
        &controller,
        ComputeUnit::Accel,
        WorkClass::Metadata,
        None,
        "meta",
        &granted,
    );
    until(&controller, |s| s.queued_work == 2 && s.suspended_work == 2).await;
    // What the user waits for still runs.
    let explicit = tokio::time::timeout(
        Duration::from_secs(1),
        controller.admit(
            ComputeUnit::Cpu,
            WorkClass::Explicit,
            None,
            &RuntimeCancellation::default(),
        ),
    )
    .await
    .expect("explicit work runs under critical pressure")
    .unwrap();
    drop(explicit);
    // Warn readmits metadata, not background.
    controller.set_memory_pressure(MemoryPressure::Warn);
    let (label, meta) = next_grant(&mut grants).await;
    assert_eq!(label, "meta");
    drop(meta);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(grants.try_recv().is_err(), "background waits under warn");
    assert_eq!(controller.snapshot().memory_pressure, MemoryPressure::Warn);
    controller.set_memory_pressure(MemoryPressure::Normal);
    let (label, bg) = next_grant(&mut grants).await;
    assert_eq!(label, "bg");
    drop(bg);
}

#[tokio::test]
async fn a_job_slot_yields_to_memory_pressure() {
    let controller = Arc::new(AdmissionController::default());
    let cancel = RuntimeCancellation::default();
    let slot = controller
        .acquire_job_slot(WorkClass::Background, &cancel)
        .await
        .unwrap();
    assert!(!slot.must_yield());
    controller.set_memory_pressure(MemoryPressure::Warn);
    assert!(slot.must_yield());
    controller.set_memory_pressure(MemoryPressure::Normal);
    assert!(!slot.must_yield());
}

#[test]
fn a_deadline_defers_work_for_a_bounded_time_only() {
    let queued = Instant::now();
    assert_eq!(effective_due(None, queued), queued);
    let soon = queued + Duration::from_secs(5);
    assert_eq!(effective_due(Some(soon), queued), soon);
    let past = queued - Duration::from_secs(5);
    assert_eq!(effective_due(Some(past), queued), past);
    // An hour away still ranks ahead of anything queued two minutes later.
    let hour = queued + Duration::from_secs(3600);
    assert_eq!(effective_due(Some(hour), queued), queued + MAX_DEFER);
    assert!(effective_due(Some(hour), queued) <= effective_due(None, queued + MAX_DEFER));
}

#[tokio::test]
async fn a_reporting_checkpoint_says_why_it_waits_and_when_it_goes_on() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let mut slot = controller
        .acquire_job_slot(WorkClass::Background, &RuntimeCancellation::default())
        .await
        .unwrap();
    let said = Arc::new(Mutex::new(Vec::new()));
    let record = {
        let said = Arc::clone(&said);
        move |reason: Option<SlotWait>| said.lock().unwrap().push(reason)
    };
    // Nothing to wait for: nothing is said.
    slot.checkpoint_reporting(&RuntimeCancellation::default(), &record)
        .await
        .unwrap();
    assert!(said.lock().unwrap().is_empty());
    assert_eq!(slot.wait_reason(), None);

    let playback = controller.playback_started();
    assert_eq!(slot.wait_reason(), Some(SlotWait::Playback));
    let resumed = tokio::spawn({
        let record = record.clone();
        async move {
            slot.checkpoint_reporting(&RuntimeCancellation::default(), &record)
                .await
                .map(|_| slot)
        }
    });
    tokio::time::timeout(DEADLINE, async {
        while said.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(
        !resumed.is_finished(),
        "the job waits while something plays"
    );
    drop(playback);
    let mut slot = tokio::time::timeout(DEADLINE, resumed)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(*said.lock().unwrap(), vec![Some(SlotWait::Playback), None]);

    // Stopped while it waits: it never says it goes on.
    said.lock().unwrap().clear();
    controller.set_memory_pressure(MemoryPressure::Critical);
    let stop = RuntimeCancellation::default();
    let stopped = tokio::spawn({
        let stop = stop.clone();
        async move { slot.checkpoint_reporting(&stop, &record).await }
    });
    tokio::time::timeout(DEADLINE, async {
        while said.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    stop.cancel();
    assert!(stopped.await.unwrap().is_err());
    assert_eq!(*said.lock().unwrap(), vec![Some(SlotWait::Memory)]);
}

#[tokio::test]
async fn a_released_slot_reports_busy_while_another_job_is_queued() {
    let controller = Arc::new(AdmissionController::new(ResourceBudget::LOW_RESOURCE));
    let mut slot = controller
        .acquire_job_slot(WorkClass::Background, &RuntimeCancellation::default())
        .await
        .unwrap();
    slot.release();
    assert_eq!(
        slot.wait_reason(),
        None,
        "a free lane takes it back at once"
    );
    let held = controller
        .acquire_job_slot(WorkClass::Explicit, &RuntimeCancellation::default())
        .await
        .unwrap();
    assert_eq!(slot.wait_reason(), Some(SlotWait::Busy));
    drop(held);
}
