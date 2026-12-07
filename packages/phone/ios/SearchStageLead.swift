import ArdiaDesign
import SwiftUI
import UIKit

final class StageLead: UIView {
  private let shape: StageMorphView
  private var growth: UIViewPropertyAnimator?
  private var faceFade: UIViewPropertyAnimator?

  init(look: StageMorphLook, from start: CGRect, radius: CGFloat, face: UIView?) {
    shape = StageMorphView(look: look, contents: nil, cardSize: start.size, fieldCenter: start.height / 2)
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    addSubview(shape)
    UIView.performWithoutAnimation {
      shape.shape(to: start, radius: radius)
      if let face { shape.carry(face, shown: true) }
    }
  }

  required init?(coder: NSCoder) { nil }

  var shownShape: StageMorph.Start? {
    guard let shown = shape.layer.presentation(), !shown.frame.isEmpty else { return nil }
    return StageMorph.Start(frame: shown.frame, radius: min(shape.shownRadius, shown.frame.height / 2))
  }

  func grow(to target: CGRect, radius: CGFloat) {
    let growth = UIViewPropertyAnimator(duration: 0, timingParameters: Motion.stageDeepen.stageTimingParameters)
    growth.addAnimations { [shape] in shape.shape(to: target, radius: radius) }
    growth.startAnimation()
    self.growth = growth
    let fade = Motion.stageFaceFade.stageAnimator { [shape] in shape.hideFace() }
    fade.startAnimation(afterDelay: Motion.stageFaceLead)
    faceFade = fade
  }

  func end() {
    growth?.stopAnimation(true)
    faceFade?.stopAnimation(true)
    removeFromSuperview()
  }
}

extension SearchStageView {
  var isCommandBar: Bool { commandTop != nil }
  var safeBottom: CGFloat { window?.safeAreaInsets.bottom ?? 0 }
  private var lead: StageLead? { subviews.lazy.compactMap { $0 as? StageLead }.first }

  func startLead(from anchor: StageAnchor?, face: StageFace?) {
    endLead()
    guard let anchor, !reduceMotionNow, !keyboardUp, !isCommandBar else { return }
    let start = convert(anchor.frame, from: nil)
    let lead = StageLead(look: look, from: start, radius: corners.anchor(height: start.height), face: face?.makeView())
    addSubview(lead)
    let side = safeAreaInsets.left + cardPlace.cardInset + cardPlace.fieldInset
    let width = max(bounds.width - side - safeAreaInsets.right - cardPlace.cardInset - cardPlace.fieldInset, start.width)
    let target = CGRect(x: side, y: start.minY, width: width, height: start.height)
    lead.grow(to: target, radius: corners.field(height: target.height))
  }

  func takeLeadShape() -> StageMorph.Start? {
    let shown = lead?.shownShape
    endLead()
    return shown
  }

  func endLead() {
    lead?.end()
  }
}
