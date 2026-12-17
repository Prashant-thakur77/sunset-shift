package com.example.xml;

import java.io.StringWriter;
import javax.xml.bind.JAXBContext;
import javax.xml.bind.JAXBException;
import javax.xml.bind.Marshaller;

/** Marshals an order with JAXB, which JDK 8 ships and JDK 11 removed. */
public final class OrderXml {
  private OrderXml() {}

  public static String toXml(Order order) throws JAXBException {
    Marshaller marshaller = JAXBContext.newInstance(Order.class).createMarshaller();
    marshaller.setProperty(Marshaller.JAXB_FRAGMENT, Boolean.TRUE);
    StringWriter out = new StringWriter();
    marshaller.marshal(order, out);
    return out.toString();
  }
}
