import Foundation
import StoreKit
import StoreKitTest
import XCTest

final class NucleumStoreKitTests: XCTestCase {
  private var session: SKTestSession!

  override func setUpWithError() throws {
    session = try SKTestSession(contentsOf: catalogURL())
    session.resetToDefaultState()
    session.clearTransactions()
    session.disableDialogs = true
  }

  private func catalogURL() throws -> URL {
    try XCTUnwrap(Bundle(for: Self.self).url(forResource: "Nucleum", withExtension: "storekit"))
  }

  /// Every product sells both plans, monthly and yearly only, under the ids the subscription screen requests.
  func testLoadsEveryPlanFromTheConfiguration() async throws {
    var expected: [String: Product.SubscriptionPeriod.Unit] = [:]
    for product in ["nucleum", "memotron", "pointron"] {
      for plan in ["sync", "nucleus"] {
        expected["app.\(product).\(plan).monthly"] = .month
        expected["app.\(product).\(plan).yearly"] = .year
      }
    }

    let catalog = try JSONDecoder().decode(StoreKitCatalog.self, from: Data(contentsOf: catalogURL()))
    let entries = catalog.products + catalog.nonRenewingSubscriptions
      + catalog.subscriptionGroups.flatMap(\.subscriptions)
    XCTAssertEqual(entries.map(\.productID).sorted(), expected.keys.sorted())

    let lifetime = "app.nucleum.nucleus.lifetime"

    let products = try await Product.products(for: Array(expected.keys) + [lifetime])

    XCTAssertEqual(Set(products.map(\.id)), Set(expected.keys))
    for product in products {
      XCTAssertEqual(product.type, .autoRenewable, product.id)
      XCTAssertEqual(product.subscription?.subscriptionPeriod.value, 1, product.id)
      XCTAssertEqual(product.subscription?.subscriptionPeriod.unit, expected[product.id], product.id)
    }
  }
}

private struct StoreKitCatalog: Decodable {
  let products: [Entry]
  let nonRenewingSubscriptions: [Entry]
  let subscriptionGroups: [SubscriptionGroup]

  struct Entry: Decodable {
    let productID: String
  }

  struct SubscriptionGroup: Decodable {
    let subscriptions: [Entry]
  }
}
